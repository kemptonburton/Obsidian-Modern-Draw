import { getStroke } from "perfect-freehand";
import { simplifyPoints, STYLUS_SAMPLE_DISTANCE, type Rectangle, type ScreenPoint } from "./geometry";
import type { InkPoint, InkStroke } from "./model";

/** Imported neutral ink follows the viewing theme while keeping its source color. */
export function inkDisplayColor(stroke: InkStroke, darkMode: boolean): string {
  if (!darkMode || !stroke.rendering || stroke.tool !== "pen") return stroke.color;
  const hex = stroke.color.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex) return stroke.color;
  const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const brightest = Math.max(...channels);
  return brightest <= 64 && brightest - Math.min(...channels) <= 16 ? "#ffffff" : stroke.color;
}

export function createStrokeOutline(
  stroke: InkStroke,
  points: readonly ScreenPoint[],
  zoom: number,
  smoothing: number,
  isComplete: boolean
): number[][] {
  // Older builds only stored pressureSensitive:false for Pencil or stylus input.
  const stylus = stroke.stylus ?? (stroke.pressureSensitive === false && !stroke.rendering);
  const samples = points.map((point, index) => ({
    x: point.x, y: point.y, pressure: stroke.points[index]?.pressure ?? 0.5
  }));
  return getStroke(
    stylus
      ? roundStylusTurns(smoothStylusSamples(simplifyPoints(samples, STYLUS_SAMPLE_DISTANCE * zoom), zoom, stroke.width, smoothing), zoom, smoothing)
      : samples,
    {
      size: stroke.width * zoom,
      thinning: stroke.tool === "highlighter" || stroke.pressureSensitive === false ? 0 : stroke.rendering === "excalidraw" ? 0.6 : 0.68,
      smoothing: stroke.rendering === "excalidraw" ? 0.5 : smoothing,
      streamline: stroke.rendering === "excalidraw" ? 0.5 : 0.62,
      easing: stroke.rendering === "excalidraw" ? (pressure) => Math.sin(pressure * Math.PI / 2) : undefined,
      simulatePressure: stroke.simulatePressure ?? false,
      start: { cap: true },
      end: { cap: true },
      last: stylus || isComplete
    }
  );
}

export interface InkPath {
  d: string;
  bounds: Rectangle;
  width?: number;
  dot?: ScreenPoint;
}

export function createNoteInkPath(stroke: InkStroke, smoothing: number, complete: boolean): InkPath | undefined {
  if (!stroke.points.length) return;
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const include = (x: number, y: number, radius = 0) => {
    bounds.left = Math.min(bounds.left, x - radius);
    bounds.top = Math.min(bounds.top, y - radius);
    bounds.right = Math.max(bounds.right, x + radius);
    bounds.bottom = Math.max(bounds.bottom, y + radius);
  };
  if (stroke.rendering || stroke.simulatePressure) {
    const outline = createStrokeOutline(stroke, stroke.points, 1, smoothing, complete);
    if (!outline.length) return;
    for (const [x, y] of outline) include(x, y);
    return { d: outlineToSvgPath(outline), bounds };
  }

  const points = smoothStylusSamples(simplifyPoints(stroke.points, STYLUS_SAMPLE_DISTANCE), 1, stroke.width, smoothing);
  const first = points[0];
  const radius = stroke.width / 2;
  const stylus = stroke.stylus ?? stroke.pressureSensitive === false;
  const constantWidth = stroke.tool === "highlighter" || stroke.pressureSensitive === false
    || points.every(({ pressure }) => pressure === 0.5);
  const corners = stylus ? fitNoteCorners(points, smoothing, Math.min(2.5, stroke.width * 0.7)) : [];
  if (constantWidth) {
    // The fitted curve stays within the bounds of its neighboring samples.
    for (const { x, y } of points) include(x, y, radius);
    const dot = points.every(({ x, y }) => x === first.x && y === first.y) ? first : undefined;
    const line = dot ? " h 0" : points.slice(1).map(({ x, y }, index) => {
      const corner = corners[index + 1];
      return corner
        ? ` L ${corner.start.x} ${corner.start.y} Q ${x} ${y} ${corner.end.x} ${corner.end.y}`
        : ` L ${x} ${y}`;
    }).join("");
    return { d: `M ${first.x} ${first.y}${line}`, bounds, width: stroke.width, dot };
  }

  // Join round brush stamps with solid strips. The subpaths use the same
  // winding so retracing a line cannot cut holes in the fill.
  let d = "";
  const brush = points.flatMap((point, index) => {
    const corner = corners[index];
    return corner ? sampleNoteCorner(corner.start, point, corner.end) : [point];
  }).map(({ x, y, pressure }) => {
    const force = Math.max(0, Math.min(1, pressure));
    const r = radius * (1 + 0.68 * (2 * force - 1));
    include(x, y, r);
    d += `M ${x + r} ${y} A ${r} ${r} 0 1 1 ${x - r} ${y} A ${r} ${r} 0 1 1 ${x + r} ${y} Z `;
    return { x, y, r };
  });
  for (let i = 1; i < brush.length; i++) {
    const a = brush[i - 1], b = brush[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const nx = -dy / length, ny = dx / length;
    d += `M ${a.x - nx * a.r} ${a.y - ny * a.r} L ${b.x - nx * b.r} ${b.y - ny * b.r} `
      + `L ${b.x + nx * b.r} ${b.y + ny * b.r} L ${a.x + nx * a.r} ${a.y + ny * a.r} Z `;
  }
  return { d: d.trimEnd(), bounds };
}

function interpolateInkPoint(a: InkPoint, b: InkPoint, amount: number): InkPoint {
  return {
    x: a.x + (b.x - a.x) * amount,
    y: a.y + (b.y - a.y) * amount,
    pressure: a.pressure + (b.pressure - a.pressure) * amount
  };
}

function fitNoteCorners(points: readonly InkPoint[], smoothing: number, maxReach: number) {
  return points.map((point, index) => {
    const before = points[index - 1];
    const after = points[index + 1];
    if (!before || !after || !smoothing) return;
    const dx = point.x - before.x, dy = point.y - before.y;
    const ex = after.x - point.x, ey = after.y - point.y;
    const incoming = Math.hypot(dx, dy);
    const outgoing = Math.hypot(ex, ey);
    if (!incoming || !outgoing) return;
    // Leave tight corners and reversals in the original place. Broad turns
    // get a short quadratic tangent to both straight segments.
    const alignment = (dx * ex + dy * ey) / (incoming * outgoing);
    if (alignment < 0 || alignment > 0.9995) return;
    const reach = Math.min(maxReach, Math.min(incoming, outgoing) * smoothing * 0.4);
    return {
      start: interpolateInkPoint(point, before, reach / incoming),
      end: interpolateInkPoint(point, after, reach / outgoing)
    };
  });
}

function sampleNoteCorner(start: InkPoint, control: InkPoint, end: InkPoint): InkPoint[] {
  // Sample the same curve finely enough that the pressure brush's connecting
  // strips approximate it within a fraction of a pixel at maximum note zoom.
  const bend = Math.hypot(start.x - 2 * control.x + end.x, start.y - 2 * control.y + end.y) / 4;
  const steps = Math.max(2, Math.ceil(Math.sqrt(bend / 0.045)));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const t = index / steps;
    return interpolateInkPoint(interpolateInkPoint(start, control, t), interpolateInkPoint(control, end, t), t);
  });
}

function smoothStylusSamples(samples: InkStroke["points"], zoom: number, width: number, smoothing: number): InkStroke["points"] {
  const maximumShift = Math.min(1, width * 0.35) * zoom;
  return samples.map((point, index) => {
    if (!index || index === samples.length - 1) return point;
    const { x, y, pressure } = point;
    const { x: ax, y: ay, pressure: ap } = samples[index - 1];
    const { x: bx, y: by, pressure: bp } = samples[index + 1];
    const before = Math.hypot(x - ax, y - ay);
    const after = Math.hypot(bx - x, by - y);
    if (before + after <= 0) return point;
    const progress = before / (before + after);
    const dx = ax + (bx - ax) * progress - x;
    const dy = ay + (by - ay) * progress - y;
    const blend = Math.min(smoothing, maximumShift / (Math.hypot(dx, dy) || 1));
    const adjustedPressure = pressure + (ap + (bp - ap) * progress - pressure) * smoothing / 2;
    return { x: x + dx * blend, y: y + dy * blend, pressure: adjustedPressure };
  });
}

/** Fill the gaps around broad turns without rounding off sharp corners or moving the Pencil tip. */
function roundStylusTurns(samples: InkStroke["points"], zoom: number, smoothing: number): InkStroke["points"] {
  if (samples.length < 3 || !smoothing) return samples;
  const rounded = [samples[0]];
  for (let index = 1; index < samples.length - 1; index++) {
    const before = samples[index - 1];
    const point = samples[index];
    const after = samples[index + 1];
    const into = { x: point.x - before.x, y: point.y - before.y };
    const away = { x: after.x - point.x, y: after.y - point.y };
    const firstLength = Math.hypot(into.x, into.y);
    const secondLength = Math.hypot(away.x, away.y);
    const shortest = Math.min(firstLength, secondLength);
    const alignment = (into.x * away.x + into.y * away.y) / (firstLength * secondLength || 1);
    if (shortest < 2 * zoom || alignment < 0 || alignment > 0.998) {
      rounded.push(point);
      continue;
    }
    const reach = shortest * smoothing * 0.35;
    const start = { x: point.x - into.x * reach / firstLength, y: point.y - into.y * reach / firstLength };
    const end = { x: point.x + away.x * reach / secondLength, y: point.y + away.y * reach / secondLength };
    rounded.push({ ...start, pressure: point.pressure }, {
      x: (start.x + 2 * point.x + end.x) / 4,
      y: (start.y + 2 * point.y + end.y) / 4,
      pressure: point.pressure
    }, { ...end, pressure: point.pressure });
  }
  rounded.push(samples[samples.length - 1]);
  return rounded;
}

export function outlineToSvgPath(outline: readonly number[][]): string {
  if (outline.length === 0) return "";
  if (outline.length === 1) {
    const [x, y] = outline[0];
    return `M ${x} ${y} Z`;
  }
  let path = `M ${outline[0][0]} ${outline[0][1]}`;
  for (let index = 1; index < outline.length - 1; index += 1) {
    const point = outline[index];
    const next = outline[index + 1];
    path += ` Q ${point[0]} ${point[1]} ${(point[0] + next[0]) / 2} ${(point[1] + next[1]) / 2}`;
  }
  return `${path} Z`;
}
