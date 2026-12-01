import * as laserPointerModule from "@excalidraw/laser-pointer";
import { getStroke } from "perfect-freehand";
import { simplifyPoints, STYLUS_SAMPLE_DISTANCE, type Rectangle, type ScreenPoint } from "./geometry";
import type { InkPoint, InkStroke } from "./model";

// The package's CommonJS entry exposes its module under default in Node.
const { LaserPointer } = (Reflect.get(laserPointerModule, "default") as typeof laserPointerModule | undefined)
  ?? laserPointerModule;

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

  const samples = simplifyPoints(stroke.points, STYLUS_SAMPLE_DISTANCE);
  const stylus = stroke.stylus ?? (stroke.pressureSensitive === false);
  const points = stylus
    ? smoothNoteSamples(samples, stroke.width, smoothing)
    : smoothStylusSamples(samples, 1, stroke.width, smoothing);
  const first = points[0];
  const radius = stroke.width / 2;
  const constantWidth = stroke.tool === "highlighter" || stroke.pressureSensitive === false
    || samples.every(({ pressure }) => pressure === 0.5);
  if (stroke.tool === "pen" && stroke.pressureSensitive === false && stylus && radius >= 0.5) {
    return createFixedWidthNoteOutline(points, radius, smoothing);
  }
  const curves = stylus && smoothing > 0 ? fitNoteCurves(points) : [];
  if (constantWidth) {
    for (const { x, y } of points) include(x, y, radius);
    const dot = points.every(({ x, y }) => x === first.x && y === first.y) ? first : undefined;
    const line = dot ? " h 0" : points.slice(1).map(({ x, y }, index) => {
      const curve = curves[index];
      if (!curve) return ` L ${x} ${y}`;
      const [a, b] = curve;
      include(a.x, a.y, radius);
      include(b.x, b.y, radius);
      return ` C ${a.x} ${a.y} ${b.x} ${b.y} ${x} ${y}`;
    }).join("");
    return { d: `M ${first.x} ${first.y}${line}`, bounds, width: stroke.width, dot };
  }

  // Join round brush stamps with solid strips. The subpaths use the same
  // winding so retracing a line cannot cut holes in the fill.
  let d = "";
  const brush = points.flatMap((point, index) => {
    const curve = curves[index - 1];
    return curve ? sampleNoteCurve(points[index - 1], ...curve, point) : [point];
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
    const radiusChange = a.r - b.r;
    if (length <= Math.abs(radiusChange)) continue;
    // Follow the shared tangents of the two circles so a pressure change
    // doesn't leave a scallop where the connecting strip meets a stamp.
    const along = radiusChange / length;
    const across = Math.sqrt(1 - along * along);
    const ux = dx / length, uy = dy / length;
    const ax = ux * along + uy * across, ay = uy * along - ux * across;
    const bx = ux * along - uy * across, by = uy * along + ux * across;
    d += `M ${a.x + ax * a.r} ${a.y + ay * a.r} L ${b.x + ax * b.r} ${b.y + ay * b.r} `
      + `L ${b.x + bx * b.r} ${b.y + by * b.r} L ${a.x + bx * a.r} ${a.y + by * a.r} Z `;
  }
  return { d: d.trimEnd(), bounds };
}

function createFixedWidthNoteOutline(points: readonly InkPoint[], radius: number, smoothing: number): InkPath {
  // Excalidraw uses the laser outline with full pressure and pen streamline.
  // Modern Draw stores the actual diameter rather than an Excalidraw size preset.
  const newOutline = () => new LaserPointer({ size: radius, streamline: 0.2, simplify: 0 });
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const coordinate = (value: number) => Math.round(value * 1000) / 1000;
  let laser = newOutline();
  let path = "";
  let winding: number | undefined;
  const appendOutline = () => {
    const outline = laser.getStrokeOutline();
    const [firstX, firstY] = outline[0];
    const area = outline.reduce((sum, [x, y], index) => {
      const [nx, ny] = outline[(index + 1) % outline.length];
      return sum + (x - firstX) * (ny - firstY) - (y - firstY) * (nx - firstX);
    }, 0);
    winding ??= Math.sign(area);
    if (area * winding < 0) outline.reverse();
    const contour = smoothFixedWidthContour(outline, radius, smoothing);
    const first = contour[0];
    const last = contour[contour.length - 1];
    const start = `${coordinate((first.x + last.x) / 2)} ${coordinate((first.y + last.y) / 2)}`;
    const curves = contour.map(({ x, y }, index) => {
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x);
      bounds.bottom = Math.max(bounds.bottom, y);
      const { x: nx, y: ny } = contour[(index + 1) % contour.length];
      return `${coordinate(x)} ${coordinate(y)} ${coordinate((x + nx) / 2)} ${coordinate((y + ny) / 2)}`;
    });
    // The first and last quadratics share a tangent at the closing midpoint.
    path += ` M ${start} Q ${curves.join(" ")} Z`;
  };
  for (let i = 0; i < points.length; i++) {
    const { x, y } = points[i];
    const previous = points[i - 1], next = points[i + 1];
    if (previous && next) {
      const dx = x - previous.x, dy = y - previous.y;
      const nx = next.x - x, ny = next.y - y;
      if (dx * nx + dy * ny < -0.85 * Math.hypot(dx, dy) * Math.hypot(nx, ny)) {
        // An almost exact reversal can fold the outline back into itself.
        // Cap both pieces at the same point and fill them in one operation.
        laser.options.streamline = 0;
        laser.addPoint([x, y, 1]);
        appendOutline();
        laser = newOutline();
      }
    }
    laser.addPoint([x, y, 1]);
  }
  appendOutline();
  return { d: path.trimStart(), bounds };
}

function smoothFixedWidthContour(
  outline: readonly (readonly number[])[], radius: number, smoothing: number
): ScreenPoint[] {
  const contour = outline.flatMap(([x, y], index) => {
    const [beforeX, beforeY] = outline[(index + outline.length - 1) % outline.length];
    return x === beforeX && y === beforeY ? [] : [{ x, y }];
  });
  if (!smoothing || contour.length < 3) return contour.length ? contour : outline.map(([x, y]) => ({ x, y }));

  const pass = (vertices: readonly ScreenPoint[], amount: number) => vertices.map(({ x, y }, index) => {
    const before = vertices[(index + vertices.length - 1) % vertices.length];
    const after = vertices[(index + 1) % vertices.length];
    const incoming = Math.hypot(x - before.x, y - before.y);
    const outgoing = Math.hypot(after.x - x, after.y - y);
    const fraction = incoming / (incoming + outgoing || 1);
    return {
      x: x + (before.x + (after.x - before.x) * fraction - x) * amount,
      y: y + (before.y + (after.y - before.y) * fraction - y) * amount
    };
  });
  // Smooth the boundary in both directions. The second pass counteracts
  // shrinkage at caps and in small loops, while short jagged edges stay damped.
  const amount = 0.5 * (1 - (1 - smoothing) ** 3);
  const smoothed = pass(pass(contour, amount), -1.02 * amount);
  const limit = Math.min(radius * 0.24, 0.38) * smoothing;
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of contour) {
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.right = Math.max(bounds.right, x);
    bounds.bottom = Math.max(bounds.bottom, y);
  }
  return contour.map(({ x, y }, index) => {
    const dx = smoothed[index].x - x, dy = smoothed[index].y - y;
    const scale = Math.min(1, limit / (Math.hypot(dx, dy) || 1));
    return {
      x: Math.max(bounds.left, Math.min(bounds.right, x + dx * scale)),
      y: Math.max(bounds.top, Math.min(bounds.bottom, y + dy * scale))
    };
  });
}

function interpolateInkPoint(a: InkPoint, b: InkPoint, amount: number): InkPoint {
  return {
    x: a.x + (b.x - a.x) * amount,
    y: a.y + (b.y - a.y) * amount,
    pressure: a.pressure + (b.pressure - a.pressure) * amount
  };
}

function smoothNoteSamples(samples: InkPoint[], width: number, smoothing: number): InkPoint[] {
  if (samples.length < 3 || !smoothing) return samples;
  const distances = [0];
  const areas = [{ x: 0, y: 0, pressure: 0 }];
  const integrals = [{ x: 0, y: 0, pressure: 0 }];
  // Integrate along the centerline so unevenly spaced Pencil samples get
  // weighted by distance traveled, rather than by how often they arrived.
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    distances.push(distances[i - 1] + length);
    const area = areas[i - 1];
    const integral = integrals[i - 1];
    const squared = length * length / 6;
    integrals.push({
      x: integral.x + area.x * length + (2 * a.x + b.x) * squared,
      y: integral.y + area.y * length + (2 * a.y + b.y) * squared,
      pressure: integral.pressure + area.pressure * length + (2 * a.pressure + b.pressure) * squared
    });
    areas.push({
      x: area.x + (a.x + b.x) * length / 2,
      y: area.y + (a.y + b.y) * length / 2,
      pressure: area.pressure + (a.pressure + b.pressure) * length / 2
    });
  }
  const atDistance = (distance: number) => {
    let left = 0, right = distances.length - 1;
    while (right - left > 1) {
      const middle = Math.floor((left + right) / 2);
      if (distances[middle] <= distance) left = middle;
      else right = middle;
    }
    const length = distance - distances[left];
    const start = samples[left];
    const point = interpolateInkPoint(start, samples[right], length / (distances[right] - distances[left] || 1));
    const area = areas[left];
    const integral = integrals[left];
    const squared = length * length / 6;
    return {
      point,
      x: integral.x + area.x * length + (2 * start.x + point.x) * squared,
      y: integral.y + area.y * length + (2 * start.y + point.y) * squared,
      pressure: integral.pressure + area.pressure * length + (2 * start.pressure + point.pressure) * squared
    };
  };
  const total = distances[distances.length - 1];
  const averagingDistance = Math.min(8, Math.max(4, width * 2.2));
  const maxShift = Math.min(1.4, width * 0.55) * smoothing;
  const strength = 1 - (1 - smoothing) ** 3;
  return samples.map((point, i) => {
    const distance = distances[i];
    const available = Math.min(averagingDistance, distance, total - distance);
    if (available < 0.25) return point;
    // Check direction over a shorter distance than the smoothing window so
    // a tight, rounded loop isn't mistaken for an abrupt reversal.
    const turnSpan = Math.min(2.5, available);
    const entry = atDistance(distance - turnSpan);
    const exit = atDistance(distance + turnSpan);
    const ax = point.x - entry.point.x, ay = point.y - entry.point.y;
    const bx = exit.point.x - point.x, by = exit.point.y - point.y;
    const alignment = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1);
    const span = alignment < 0.35 ? turnSpan : available;
    const before = span === turnSpan ? entry : atDistance(distance - span);
    const after = span === turnSpan ? exit : atDistance(distance + span);
    // The second difference integrates a triangular window. Giving nearby
    // samples more weight damps repeating steps while preserving tighter curves.
    const center = integrals[i];
    const weight = span * span;
    const dx = (after.x - 2 * center.x + before.x) / weight - point.x;
    const dy = (after.y - 2 * center.y + before.y) / weight - point.y;
    const blend = alignment < -0.35 ? 0 : Math.min(strength, maxShift / (Math.hypot(dx, dy) || 1));
    const averagePressure = (after.pressure - 2 * center.pressure + before.pressure) / weight;
    return {
      x: point.x + dx * blend,
      y: point.y + dy * blend,
      pressure: point.pressure + (averagePressure - point.pressure) * smoothing
    };
  });
}

function fitNoteCurves(points: readonly InkPoint[]): ([InkPoint, InkPoint] | undefined)[] {
  const tangents = points.map((point, index) => {
    const before = points[index - 1];
    const after = points[index + 1];
    if (!before || !after) return;
    const dx = point.x - before.x, dy = point.y - before.y;
    const ex = after.x - point.x, ey = after.y - point.y;
    const incoming = Math.hypot(dx, dy);
    const outgoing = Math.hypot(ex, ey);
    if (!incoming || !outgoing) return;
    if (dx * ex + dy * ey < -0.55 * incoming * outgoing) return;
    const x = dx / incoming + ex / outgoing;
    const y = dy / incoming + ey / outgoing;
    const length = Math.hypot(x, y);
    return {
      x: x / length,
      y: y / length,
      reach: Math.min(incoming, outgoing) / 2
    };
  });
  return points.slice(1).map((end, index) => {
    const start = points[index];
    const dx = end.x - start.x, dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (!length) return;
    // Neighboring spans share each tangent. Limiting the handles keeps
    // tightly spaced samples and abrupt reversals from growing loops.
    const a = tangents[index], b = tangents[index + 1];
    const c1 = interpolateInkPoint(start, end, 1 / 3);
    const c2 = interpolateInkPoint(start, end, 2 / 3);
    if (a) {
      const reach = Math.min(length / 3, a.reach);
      c1.x = start.x + a.x * reach;
      c1.y = start.y + a.y * reach;
    }
    if (b) {
      const reach = Math.min(length / 3, b.reach);
      c2.x = end.x - b.x * reach;
      c2.y = end.y - b.y * reach;
    }
    const bend = Math.max(Math.abs(dx * (c1.y - start.y) - dy * (c1.x - start.x)),
      Math.abs(dx * (c2.y - start.y) - dy * (c2.x - start.x))) / length;
    return bend > 0.003 ? [c1, c2] : undefined;
  });
}

function sampleNoteCurve(start: InkPoint, a: InkPoint, b: InkPoint, end: InkPoint): InkPoint[] {
  const curvature = Math.max(Math.hypot(start.x - 2 * a.x + b.x, start.y - 2 * a.y + b.y),
    Math.hypot(a.x - 2 * b.x + end.x, a.y - 2 * b.y + end.y));
  const steps = Math.max(2, Math.ceil(Math.sqrt(0.75 * curvature / 0.045)));
  return Array.from({ length: steps }, (_, index) => {
    const t = (index + 1) / steps;
    const left = interpolateInkPoint(start, a, t);
    const middle = interpolateInkPoint(a, b, t);
    const right = interpolateInkPoint(b, end, t);
    return interpolateInkPoint(interpolateInkPoint(left, middle, t), interpolateInkPoint(middle, right, t), t);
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
