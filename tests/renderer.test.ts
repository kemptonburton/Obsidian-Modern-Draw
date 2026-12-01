import assert from "node:assert/strict";
import test from "node:test";
import { createNoteInkPath, createStrokeOutline, inkDisplayColor, outlineToSvgPath } from "../src/ink-renderer";
import { simplifyPoints, STYLUS_SAMPLE_DISTANCE } from "../src/geometry";
import { decodeInk, encodeInk } from "../src/ink-storage";
import type { InkStroke } from "../src/model";

test("imported dark neutral ink adapts to dark mode and preserves source colors", () => {
  const stroke: InkStroke = { id: "import", tool: "pen", rendering: "onenote", color: "#000000", width: 3, opacity: 1, anchor: { pos: 0, lineText: "" }, points: [] };
  assert.equal(inkDisplayColor(stroke, true), "#ffffff");
  assert.equal(inkDisplayColor(stroke, false), "#000000");
  assert.equal(stroke.color, "#000000");
  assert.equal(inkDisplayColor({ ...stroke, rendering: "excalidraw", color: "#1e1e1e" }, true), "#ffffff");
  for (const color of ["#E71225", "#33CCFF", "#66CC00", "#004F8B", "#FFFFFF", "#e03131", "#1971c2", "#6741d9"]) {
    assert.equal(inkDisplayColor({ ...stroke, color }, true), color);
  }
  assert.equal(inkDisplayColor({ ...stroke, rendering: undefined }, true), "#000000");
  assert.equal(inkDisplayColor({ ...stroke, tool: "highlighter" }, true), "#000000");
});

test("shared renderer produces the same reusable vector outline for every surface", () => {
  const stroke: InkStroke = {
    id: "shared-renderer",
    tool: "pen",
    color: "#ff0000",
    width: 3,
    opacity: 1,
    anchor: { pos: 0, lineText: "" },
    points: [
      { x: 10, y: 10, pressure: 0.3 },
      { x: 20, y: 16, pressure: 0.7 },
      { x: 34, y: 12, pressure: 0.5 }
    ]
  };
  const outline = createStrokeOutline(stroke, stroke.points, 1, 0.72, true);
  assert.ok(outline.length > stroke.points.length);
  const path = outlineToSvgPath(outline);
  assert.match(path, /^M /);
  assert.match(path, / Q /);
  assert.match(path, / Z$/);
});

test("constant-width stylus ink keeps its outline across pressure changes and save reloads", () => {
  const stroke: InkStroke = {
    id: "constant-width", tool: "pen", color: "#07599c", width: 3, opacity: 1,
    anchor: { pos: 0, lineText: "" }, pressureSensitive: false, stylus: true,
    points: [0.1, 0.3, 0.9, 1].map((pressure, index) => ({ x: index * 10, y: index * 4, pressure }))
  };
  const flat = { ...stroke, points: stroke.points.map((point) => ({ ...point, pressure: 0.5 })) };
  const outline = (ink: InkStroke) => createStrokeOutline(ink, ink.points, 1, 0.72, true);
  assert.deepEqual(outline(stroke), outline(flat));
  assert.notDeepEqual(outline({ ...stroke, pressureSensitive: undefined }), outline(flat));
  const saved = decodeInk(encodeInk({ version: 1, sourcePath: "page.md", updatedAt: "test", strokes: [stroke] }));
  assert.equal(saved.strokes[0].pressureSensitive, false);
  assert.deepEqual(outline(saved.strokes[0]), outline(stroke));
  const path = createNoteInkPath(stroke, 0.72, true);
  assert.equal(path?.width, 3);
  assert.match(path!.d, / L /);
  assert.deepEqual(createNoteInkPath(flat, 0.72, false), path);
  assert.deepEqual(createNoteInkPath(saved.strokes[0], 0.72, true), path);
  const pressurePath = createNoteInkPath({ ...stroke, pressureSensitive: undefined }, 0.72, true);
  assert.equal(pressurePath?.width, undefined);
  assert.match(pressurePath!.d, / Z$/);
});

test("stylus rendering reduces the effect of stair-stepped input on a narrow stroke edge", () => {
  const stroke: InkStroke = {
    id: "quantized", tool: "pen", color: "#07599c", width: 2, opacity: 1, pressureSensitive: false,
    anchor: { pos: 0, lineText: "" },
    points: Array.from({ length: 32 }, (_, index) => ({ x: index * 1.5, y: index % 2 * 0.84 - 0.42, pressure: 0.5 }))
  };
  const edgeError = (stylus?: boolean): number => {
    const outline = createStrokeOutline({ ...stroke, stylus }, stroke.points, 1, 0.72, true);
    const interior = outline.filter(([x, y]) => x > 7 && x < 35 && y > 0);
    return Math.hypot(...interior.map(([, y]) => y - 1)) / Math.sqrt(interior.length);
  };
  assert.ok(edgeError(true) < edgeError(false) / 2);
  assert.equal(edgeError(), edgeError(true));
});

test("live Pencil ink uses the same path as the saved stroke", () => {
  const live: InkStroke = {
    id: "live", tool: "pen", color: "#07599c", width: 3, opacity: 1,
    anchor: { pos: 0, lineText: "" }, stylus: true,
    points: [[0, 0], [0, 0], [0.17, 0.12], [4, 0], [4, 0], [8, 2], [8.03, 2], [10, 6]]
      .map(([x, y], index) => ({ x, y, pressure: 0.3 + index * 0.08 }))
  };
  const saved = { ...live, points: simplifyPoints(live.points, STYLUS_SAMPLE_DISTANCE) };
  for (const pressureSensitive of [true, false]) {
    const preview = createNoteInkPath({ ...live, pressureSensitive }, 0.72, false);
    const finished = createNoteInkPath({ ...saved, pressureSensitive }, 0.72, true);
    assert.deepEqual(preview, finished);
    if (!pressureSensitive) {
      assert.match(preview!.d, /^M 0 0 .* C .* 10 6$/);
      assert.doesNotMatch(createNoteInkPath({ ...live, pressureSensitive }, 0, false)!.d, / C /);
    }
  }
  const retraced = {
    ...live, pressureSensitive: false,
    points: [0, 10, 0].map(x => ({ x, y: 0, pressure: 0.5 }))
  };
  assert.equal(createNoteInkPath(retraced, 1, false)!.d, "M 0 0 L 10 0 L 0 0");
});

test("whole-pixel Pencil samples form a continuous tangent around a broad turn", () => {
  const stroke: InkStroke = {
    id: "coarse-curve", tool: "pen", color: "#07599c", width: 3, opacity: 1,
    anchor: { pos: 0, lineText: "" }, stylus: true, pressureSensitive: false,
    points: [[0, 0], [4, -4], [10, -6], [16, -4], [20, 0]].map(([x, y]) => ({ x, y, pressure: 0.5 }))
  };
  const path = createNoteInkPath(stroke, 0.72, false)!.d;
  const segments = path.split(" C ").slice(1).map(segment => segment.split(" ").map(Number));
  assert.equal(segments.length, stroke.points.length - 1);
  for (let i = 1; i < segments.length; i++) {
    const [, , tailX, tailY, x, y] = segments[i - 1];
    const [headX, headY] = segments[i];
    const ax = x - tailX, ay = y - tailY;
    const bx = headX - x, by = headY - y;
    assert.ok(Math.abs(ax * by - ay * bx) < 1e-7);
    assert.ok(ax * bx + ay * by > 0);
  }
});
