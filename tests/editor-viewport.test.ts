import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium, webkit } from "playwright-core";

const useWebKit = process.env.MODERN_DRAW_TEST_WEBKIT === "1";
const browserPath = (useWebKit ? [webkit.executablePath()] : [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome"
]).find((candidate) => candidate && existsSync(candidate));

test("note ink moves with the scroller and stays registered through mobile pinch zoom", { skip: !browserPath }, async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import {EditorState} from "@codemirror/state";
      import {history} from "@codemirror/commands";
      import {Decoration, EditorView, WidgetType} from "@codemirror/view";
      import {editorInfoField, imageEmbed, MarkdownView, Platform} from "obsidian";
      import {DrawingController} from "./src/controller";
      import {createInkEditorExtension} from "./src/editor-extension";
      import {InkDocument} from "./src/ink-store";
      import {NoteViewStore} from "./src/note-view";
      import {decodeInk, encodeInk} from "./src/ink-storage";
      import {DEFAULT_SETTINGS} from "./src/model";

      const controller = new DrawingController({...DEFAULT_SETTINGS, penOnly: true, writingHand: "left"});
      const owner = Object.assign(new MarkdownView(), {file: {path: "Test.md", extension: "md"}});
      const notes = new Map();
      const saves = new Map();
      saves.set("Legacy Left.md", encodeInk({ version: 1, sourcePath: "Legacy Left.md",
        updatedAt: "", strokes: [], canvasLayout: "left-scroll" }));
      const getInk = (path) => {
        if (notes.has(path)) return notes.get(path);
        const drawing = new InkDocument(path, []);
        if (saves.has(path)) drawing.applySynced(decodeInk(saves.get(path)), false);
        drawing.subscribe(persist => { if (persist) saves.set(path, encodeInk(drawing.data())); });
        notes.set(path, drawing);
        return drawing;
      };
      const ink = getInk(owner.file.path);
      const localStorage = new Map();
      const sync = { deviceName: "Desktop" };
      const app = {
        workspace: {getActiveViewOfType: () => null},
        internalPlugins: { getEnabledPluginById: () => sync },
        loadLocalStorage: key => localStorage.get(key) ?? null,
        saveLocalStorage: (key, value) => value === null ? localStorage.delete(key) : localStorage.set(key, value)
      };
      const noteViews = new NoteViewStore(app);
      const extension = createInkEditorExtension({
        app, noteViews, controller,
        store: {getDocument: async path => getInk(path)},
        regions: {attachNote: () => ({
          surface: {screenRegions: () => [], setSelection() {}}, refresh() {}, destroy() {}
        })}, importPdf() {}, async saveSettings() {}
      });
      class ImageWidget extends WidgetType {
        toDOM(view) {
          const embed = imageEmbed();
          embed.querySelector("img").addEventListener("click", () => view.focus());
          return embed;
        }
      }
      const imageRow = 8;
      const state = EditorState.create({
        doc: "test line\\n".repeat(imageRow - 1) + "![[crop.png]]\\n" + "test line\\n".repeat(400 - imageRow),
        extensions: [editorInfoField.init(() => owner), EditorState.allowMultipleSelections.of(true), history(), extension,
          EditorView.decorations.compute(["doc"], ({doc}) => {
            const imageLine = doc.line(imageRow);
            return imageLine.text.includes("![[crop.png")
              ? Decoration.set([Decoration.widget({widget: new ImageWidget()}).range(imageLine.from)]) : Decoration.none;
          })]
      });
      const anchor = state.doc.line(imageRow);
      ink.commitFloatingImages([{id: "registration-image", source: "crop.png", occurrence: 0,
        anchor: {pos: anchor.from, lineText: anchor.text}, x: 250, y: 220, width: 95}]);
      const view = new EditorView({state, parent: document.querySelector("#editor")});
      const sizer = document.createElement("div");
      sizer.className = "cm-sizer";
      const title = document.createElement("div");
      title.className = "inline-title";
      title.contentEditable = "true";
      title.textContent = "Lecture Notes";
      const properties = document.createElement("div");
      properties.className = "metadata-container";
      properties.innerHTML = '<svg class="metadata-property-icon" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'
        + '<span class="metadata-property-label">Properties</span>';
      view.scrollDOM.insertBefore(sizer, view.contentDOM);
      sizer.append(title, properties, view.contentDOM);
      const vector = document.querySelector(".modern-draw-note-ink");
      const row = 17;
      const position = state.doc.line(row).from;
      const zoom = () => Number(view.scrollDOM.style.getPropertyValue("--modern-draw-note-zoom") || 1);
      const textY = () => view.documentTop + view.lineBlockAt(position).top + 4 * zoom();
      let inkOffset = 0;
      const placement = (id) => {
        const path = vector.querySelector('[data-stroke-id="' + id + '"] path:last-child');
        const point = ink.strokes.find(stroke => stroke.id === id)?.points[0];
        const transform = path?.getScreenCTM();
        if (!point || !transform) return null;
        const location = new DOMPoint(point.x, point.y).matrixTransform(transform);
        return {x: location.x, y: location.y, scale: transform.d};
      };
      const painted = {
        has: (id) => placement(id) !== null,
        get: (id) => placement(id)?.y
      };
      window.fixture = {
        view, vector, controller, ink, zoom, noteViews, painted, notes, sync, platform: Platform,
        layout() {
          const bounds = (element) => {
            const {left, top, width, height} = element.getBoundingClientRect();
            return {left, top, width, height};
          };
          return {viewport: bounds(view.scrollDOM), toolbar: bounds(view.dom.querySelector(".modern-draw-toolbar")),
            title: bounds(title), properties: bounds(properties), text: bounds(view.contentDOM),
            propertyIcon: bounds(properties.querySelector("svg")), propertyLabel: bounds(properties.querySelector("span"))};
        },
        imageRegistration() {
          const image = view.dom.querySelector(".modern-draw-floating-image img:not([hidden] *)");
          const registration = placement("registration");
          if (!image || !registration) return null;
          const crop = image.getBoundingClientRect();
          return {x: registration.x - crop.left, y: registration.y - crop.top,
            width: crop.width, scale: registration.scale, cropTop: crop.top};
        },
        moveCropDown() {
          const target = view.state.doc.line(180);
          const shift = (target.number - row) * 24;
          ink.commitState(ink.strokes.slice(0, 1).map(stroke => ({...stroke, points:
            stroke.points.map(point => ({...point, y: point.y + shift}))})),
            ink.floatingImages.map(image => ({...image, y: image.y + shift})));
          view.scrollDOM.scrollTop += shift;
        },
        savedLayout: path => saves.has(path) ? decodeInk(saves.get(path)).canvasLayout : undefined,
        drawAcrossLineBoundary() {
          const target = view.scrollDOM;
          const viewport = target.getBoundingClientRect();
          const boundary = view.documentTop + view.lineBlockAt(position).bottom;
          for (const [id, y] of [[51, boundary - 4], [52, boundary + 4]]) {
            for (const [type, x] of [["pointerdown", 315], ["pointermove", 345], ["pointerup", 365]]) {
              target.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
                pointerId: id, pointerType: "pen", clientX: viewport.left + x, clientY: y, pressure: .5
              }));
            }
          }
          return ink.strokes.slice(-2).map(({id, anchor}) => ({id, anchor: anchor.pos}));
        },
        openNote(path) {
          owner.file = { path, extension: "md" };
          view.dispatch({selection: {anchor: 0}});
        },
        seedInk() {
          const line = view.contentDOM.querySelector(".cm-line");
          inkOffset = textY() - (view.documentTop + view.lineBlockAt(anchor.from).top);
          ink.append({
            id: "registration", anchor: {pos: anchor.from, lineText: anchor.text},
            tool: "pen", color: "#181818", width: 3, opacity: 1,
            points: [{x: 250, y: inkOffset, pressure: .5}, {x: 280, y: inkOffset, pressure: .5}]
          });
          const previousInk = vector.getBoundingClientRect().top;
          const previousText = line.getBoundingClientRect().top;
          view.scrollDOM.scrollTop = 100;
          const deltas = [vector.getBoundingClientRect().top - previousInk, line.getBoundingClientRect().top - previousText];
          view.scrollDOM.scrollTop = 240;
          return deltas;
        },
        location: () => {
          return {textY: textY(), inkY: placement("registration")?.y ?? NaN,
            scrollHeight: view.scrollDOM.scrollHeight};
        }
      };
    ` },
    bundle: true, write: false, format: "iife", platform: "browser",
    plugins: [{ name: "obsidian-editor", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
      builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
        resolveDir: process.cwd(),
        contents: `
          import {StateField} from "@codemirror/state";
          export const editorInfoField = StateField.define({create: () => null, update: value => value});
          export const Platform = {isMobile: true, isIosApp: false};
          export class MarkdownView {}
          export class Component {load() {} unload() {}}
          export class Modal {}
          export class FuzzySuggestModal {}
          export class Notice {}
          export class Menu {}
          export class Setting {}
          export function imageEmbed() {
            const host = document.createElement("span");
            host.className = "image-embed modern-draw-region-embed";
            host.setAttribute("src", "crop.png");
            const image = host.appendChild(document.createElement("img"));
            image.className = "modern-draw-region-image";
            image.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='80'%3E%3Crect width='100' height='80' fill='red'/%3E%3C/svg%3E";
            return host;
          }
          export const MarkdownRenderer = {async render(_app, _text, host) { host.appendChild(imageEmbed()); }};
          export const normalizePath = path => path;
          export function setIcon() {}
        `
      }));
    } }]
  });

  const browser = await (useWebKit ? webkit : chromium).launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 640 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true
    });
    page.setDefaultTimeout(4000);
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><div class="workspace-leaf mod-active"><div id="editor" class="markdown-source-view mod-cm6"></div></div>');
    await page.addStyleTag({
      content: readFileSync("styles.css", "utf8") + `
        .cm-editor { height: 550px; }
        .cm-scroller { overflow: auto; padding: 8px 16px; }
        .cm-sizer { display: flex; flex-direction: column; max-width: 700px; margin-inline: auto; }
        .cm-line { line-height: 24px; }
        .inline-title { line-height: 32px; font-size: 26px; margin-block-end: 6px; }
        .metadata-container { height: 48px; font-size: max(13px, 1em); margin-block: 3px 12px; }
        .metadata-property-icon { width: 1em; height: 1em; }
        .metadata-container.is-collapsed { height: 16px; }
        .modern-draw-selection-toolbar { position: absolute; }
      `
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForFunction("fixture.vector.getBoundingClientRect().height > 200");
    await page.waitForSelector(".cm-line .modern-draw-floating-image img");
    assert.deepEqual(await page.evaluate("fixture.seedInk()"), [-100, -100]);
    await page.waitForFunction("Math.abs(fixture.location().inkY - fixture.location().textY) < 3");
    const imageBaseline = await page.waitForFunction("fixture.imageRegistration()").then((handle) =>
      handle.jsonValue() as Promise<{ x: number; y: number; width: number; scale: number; cropTop: number }>
    );
    const checkRegistration = async (zoom: number) => {
      const actual = await page.evaluate<typeof imageBaseline>("fixture.imageRegistration()");
      assert.ok(actual, "the floating crop should remain mounted");
      assert.ok(Math.abs(actual.scale - zoom) < 0.01, JSON.stringify(actual));
      assert.ok(Math.abs(actual.width - imageBaseline.width * zoom) < 0.5, JSON.stringify(actual));
      assert.ok(Math.abs(actual.x - imageBaseline.x * zoom) < 1.5, JSON.stringify({ actual, imageBaseline, zoom }));
      assert.ok(Math.abs(actual.y - imageBaseline.y * zoom) < 1.5, JSON.stringify({ actual, imageBaseline, zoom }));
      return actual;
    };
    type Bounds = { left: number; top: number; width: number; height: number };
    type Layout = Record<"viewport" | "toolbar" | "title" | "properties" | "text" | "propertyIcon" | "propertyLabel", Bounds>;
    const headerAt100 = await page.evaluate<Layout>("fixture.layout()");
    const checkHeaderSize = (layout: Layout, zoom: number, baseline = headerAt100) => {
      for (const key of ["title", "properties", "propertyIcon", "propertyLabel"] as const) {
        for (const dimension of ["width", "height"] as const) {
          const expected = baseline[key][dimension] * zoom;
          assert.ok(Math.abs(layout[key][dimension] - expected) < 1.5,
            JSON.stringify({ key, dimension, actual: layout[key][dimension], expected }));
        }
      }
      for (const [above, below] of [["title", "properties"], ["properties", "text"]] as const) {
        const gapAt100 = baseline[below].top - (baseline[above].top + baseline[above].height);
        const gap = layout[below].top - (layout[above].top + layout[above].height);
        assert.ok(Math.abs(gap - gapAt100 * zoom) < 1.5, JSON.stringify({ above, below, gapAt100, gap, zoom }));
      }
    };

    await page.evaluate("fixture.view.focus(); fixture.controller.setTool('pen')");
    await page.waitForFunction("!fixture.view.contentDOM.isContentEditable && document.activeElement !== fixture.view.contentDOM");
    const initial = await page.evaluate<{ textY: number; scrollHeight: number }>("fixture.location()");
    await page.touchscreen.tap(330, initial.textY);
    assert.equal(await page.evaluate("fixture.view.contentDOM.isContentEditable"), false);
    const centeredX = await page.evaluate<number>("fixture.layout().text.left");
    const wheelBefore = await page.evaluate(`(() => {
      const {view} = fixture;
      const scroll = view.scrollDOM;
      let reachedContent = 0;
      view.contentDOM.addEventListener("wheel", () => { reachedContent++; scroll.scrollTop += 80; }, {once: true});
      const start = scroll.scrollTop;
      const canceled = !view.contentDOM.dispatchEvent(new WheelEvent("wheel", {
        ctrlKey: true, deltaY: 80, clientY: 400, bubbles: true, cancelable: true
      }));
      return {start, canceled, reachedContent};
    })()`) as { start: number; canceled: boolean; reachedContent: number };
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 0.9) < 0.005");
    assert.equal(wheelBefore.canceled, true);
    assert.equal(wheelBefore.reachedContent, 0);
    assert.ok(Math.abs(await page.evaluate<number>("fixture.view.scrollDOM.scrollTop") - wheelBefore.start) < 1.5);
    assert.ok(Math.abs(await page.evaluate<number>("fixture.layout().text.left") - centeredX) < 1.5);
    await page.getByRole("button", { name: "Reset zoom", exact: true }).tap();
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 1) < 0.005");
    const gesture = async (type: "gesturestart" | "gesturechange" | "gestureend", scale: number) => {
      await page.locator(".cm-content").evaluate((target, { type, ...data }) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        target.dispatchEvent(Object.assign(event, data));
      }, { type, scale, clientX: 330, clientY: initial.textY });
    };
    await gesture("gesturestart", 1);
    await gesture("gesturechange", 1.6);
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 1.6) < 0.005");
    assert.ok(Math.abs(await page.evaluate<number>("fixture.layout().text.left") - centeredX) < 1.5);
    await gesture("gesturechange", 1);
    await gesture("gestureend", 1);
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 1) < 0.005");

    const session = useWebKit ? null : await page.context().newCDPSession(page);
    const points = (spread: number, x = 330) => [
      { x: x - spread, y: Math.round(initial.textY), id: 1 },
      { x: x + spread, y: Math.round(initial.textY), id: 2 }
    ];
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", touchPoints: ReturnType<typeof points>) => {
      if (session) {
        await session.send("Input.dispatchTouchEvent", { type, touchPoints });
      } else {
        await page.locator(".cm-scroller").evaluate((target, gesture) => {
          const event = new Event(gesture.type.toLowerCase(), { bubbles: true, cancelable: true });
          const changed = gesture.touchPoints.map(({ x, y, id }) => ({ clientX: x, clientY: y, identifier: id }));
          Object.defineProperties(event, { changedTouches: { value: changed }, touches: {
            value: gesture.released ? [] : changed
          } });
          target.dispatchEvent(event);
        }, { type, released: type === "touchEnd" || type === "touchCancel",
          touchPoints: type === "touchEnd" || type === "touchCancel" ? points(35) : touchPoints });
      }
    };
    let written: { id: string; anchor: number }[] = [];
    let initialGap = 0;
    const scrollbarWidth = "getComputedStyle(fixture.view.scrollDOM).getPropertyValue('scrollbar-width')";
    const initialScrollbarWidth = await page.evaluate(scrollbarWidth);
    for (const [start, end, zoom] of [[35, 70, 2], [70, 35, 1]]) {
      await touch("touchStart", points(start));
      await touch("touchMove", points((start + end) / 2));
      await page.waitForFunction("Math.abs(fixture.zoom() - 1.5) < 0.001");
      assert.equal(await page.evaluate(scrollbarWidth), "none");
      await checkRegistration(1.5);
      await touch("touchMove", points(end));
      await touch(zoom === 2 ? "touchEnd" : "touchCancel", []);
      assert.equal(await page.evaluate(scrollbarWidth), initialScrollbarWidth);
      await page.waitForFunction(`fixture.view.scaleY > ${zoom - 0.01} && fixture.view.scaleY < ${zoom + 0.01}`);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await checkRegistration(zoom);
      checkHeaderSize(await page.evaluate<Layout>("fixture.layout()"), zoom);
      assert.ok(Math.abs(await page.evaluate<number>("fixture.layout().text.left") - centeredX) < 1.5);
      const settled = await page.evaluate<typeof initial & { inkY: number }>("fixture.location()");
      assert.ok(Math.abs(settled.textY - initial.textY) < 3, JSON.stringify({ initial, settled }));
      assert.ok(Math.abs(settled.inkY - settled.textY) < 3, JSON.stringify(settled));
      assert.equal(await page.evaluate("fixture.noteViews.load('Test.md').zoom"), zoom);
      if (zoom === 2) {
        written = await page.evaluate("fixture.drawAcrossLineBoundary()");
        assert.notEqual(written[0].anchor, written[1].anchor);
      }
      const [first, second] = written.map(({ id }) => JSON.stringify(id));
      await page.waitForFunction(`fixture.painted.has(${first}) && fixture.painted.has(${second})`);
      const gap: number = await page.evaluate(`fixture.painted.get(${second}) - fixture.painted.get(${first})`);
      if (zoom === 2) {
        assert.ok(Math.abs(gap - 8) < 1);
        initialGap = gap;
      } else {
        assert.ok(Math.abs(gap - initialGap / 2) < 1);
      }
    }
    assert.equal(await page.evaluate("fixture.location().scrollHeight"), initial.scrollHeight);

    await page.evaluate("fixture.moveCropDown()");
    await page.waitForSelector(".modern-draw-floating-layer > div:not([hidden]) img", { state: "visible" });
    const virtualized = await checkRegistration(1);
    await touch("touchStart", points(70));
    for (const spread of [62, 53, 45, 38, 47, 58, 70]) {
      await touch("touchMove", points(spread));
      const targetZoom = spread / 70;
      await page.waitForFunction(`Math.abs(fixture.zoom() - ${targetZoom}) < 0.001`);
      const registered = await checkRegistration(targetZoom);
      const expectedTop = initial.textY + (virtualized.cropTop - initial.textY) * targetZoom;
      assert.ok(Math.abs(registered.cropTop - expectedTop) < 3, JSON.stringify({ registered, expectedTop }));
    }
    await touch("touchEnd", []);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (const [label, zoom] of [["Zoom out", 0.9], ["Zoom in", 1]] as const) {
      await page.getByRole("button", { name: label, exact: true }).tap();
      await page.waitForFunction(`Math.abs(fixture.view.scaleY - ${zoom}) < 0.005`);
      await checkRegistration(zoom);
    }
    const layout = await page.evaluate<Layout>("fixture.layout()");
    await touch("touchStart", points(100));
    await touch("touchMove", points(36));
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 0.36) < 0.005");
    await touch("touchEnd", []);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkRegistration(0.36);
    const zoomed = await page.evaluate<Layout>("fixture.layout()");
    checkHeaderSize(zoomed, 0.36);
    for (const key of ["viewport", "toolbar"] as const) {
      for (const dimension of ["left", "top", "width", "height"] as const) {
        assert.ok(Math.abs(zoomed[key][dimension] - layout[key][dimension]) < 1, JSON.stringify(zoomed[key]));
      }
    }
    assert.ok(Math.abs(zoomed.text.width - layout.text.width * 0.36) < 1, JSON.stringify(zoomed.text));
    for (const key of ["title", "properties"] as const) {
      assert.ok(Math.abs(zoomed[key].left - layout[key].left) < 1,
        JSON.stringify({ key, before: layout[key], after: zoomed[key] }));
    }
    await page.getByRole("button", { name: "Reset zoom", exact: true }).tap();
    await page.waitForFunction("Math.abs(fixture.view.scaleY - 1) < 0.005");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate("fixture.view.scrollDOM.scrollTop = 240");
    await page.waitForSelector(".cm-line .modern-draw-floating-image img", { state: "attached" });

    await page.evaluate("fixture.controller.setTool('select')");
    await page.waitForFunction("fixture.view.contentDOM.isContentEditable");

    await page.evaluate(`document.querySelector(".inline-title").focus({preventScroll: true})`);
    assert.equal(await page.evaluate("document.activeElement.classList.contains('inline-title')"), true);
    for (const tool of ["eraser", "pen", "highlighter", "lasso", "space", "space-horizontal"]) {
      await page.locator(`.modern-draw-toolbar [data-tool="${tool}"]`).tap();
      await page.waitForFunction("!fixture.view.contentDOM.isContentEditable");
      assert.equal(await page.evaluate("fixture.controller.activeTool"), tool);
      assert.equal(await page.evaluate(`(() => {
        const title = document.querySelector(".inline-title");
        title.focus({preventScroll: true});
        return document.activeElement === title;
      })()`), false);
      assert.equal(await page.evaluate(`fixture.view.contentDOM.dispatchEvent(
        new InputEvent("beforeinput", {bubbles: true, cancelable: true, inputType: "insertText", data: "x"})
      )`), false);
    }
    await page.locator('.modern-draw-toolbar [data-tool="pen"]').tap();
    const pressureModes = await page.evaluate(`(() => {
      const {view, controller, ink} = fixture;
      const draw = (id, y) => {
        const target = view.scrollDOM;
        const rect = target.getBoundingClientRect();
        for (const [type, x, pressure] of [["pointerdown", 180, 0.12], ["pointermove", 210, 0.86], ["pointerup", 230, 0]]) {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
            pointerId: id, pointerType: "pen", clientX: rect.left + x, clientY: rect.top + y, pressure
          }));
        }
      };
      controller.updateSettings({...controller.settings, stylusPressure: false});
      draw(51, 80);
      controller.updateSettings({...controller.settings, stylusPressure: true});
      draw(52, 110);
      return ink.strokes.slice(-2).map(stroke => stroke.pressureSensitive ?? true);
    })()`);
    assert.deepEqual(pressureModes, [false, true]);
    const penPath = (points: number[][], shiftKey = false) => page.evaluate(({ coordinates, shiftKey }) => {
      const { view, ink } = (window as any).fixture;
      const rect = view.scrollDOM.getBoundingClientRect();
      const before = ink.strokes.length;
      coordinates.forEach(([x, y], index) => {
        const type = index === 0 ? "pointerdown" : index === coordinates.length - 1 ? "pointerup" : "pointermove";
        view.scrollDOM.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, isPrimary: true, pointerType: "pen", pointerId: 63, shiftKey,
          clientX: rect.left + x, clientY: rect.top + y, button: 0, buttons: type === "pointerup" ? 0 : 1
        }));
      });
      return ink.strokes.length - before;
    }, { coordinates: points, shiftKey });
    await page.locator('.modern-draw-toolbar [data-tool="select"]').tap();
    assert.equal(await penPath([[610, 80], [630, 85], [650, 90]]), 0);
    await page.evaluate(`fixture.controller.updateSettings({...fixture.controller.settings,
      penPresets: [{color: "#db2777", width: 4}]})`);
    await page.locator('.modern-draw-toolbar [data-tool="lasso"]').tap();
    assert.equal(await penPath([[165, 64], [246, 64], [246, 94], [165, 94], [165, 64]]), 0);
    const preset = page.getByRole("button", { name: "Use pen preset #db2777, 4px" });
    await preset.tap();
    assert.equal(await page.evaluate("fixture.controller.activeTool"), "lasso");
    assert.equal(await page.evaluate("fixture.ink.strokes.at(-2).color"), "#db2777");
    assert.notEqual(await page.evaluate("fixture.ink.strokes.at(-1).color"), "#db2777");
    await page.getByRole("button", { name: "Undo ink", exact: true }).tap();
    assert.notEqual(await page.evaluate("fixture.ink.strokes.at(-2).color"), "#db2777");

    await page.locator('.modern-draw-toolbar [data-tool="select"]').tap();
    await page.evaluate(`fixture.view.scrollDOM.scrollTop = 0;
      fixture.ink.commitFloatingImages(fixture.ink.floatingImages.map(image => ({...image, y: 100})))`);
    const sourceImage = page.locator(".cm-line .image-embed img");
    const handle = page.locator(".cm-line .modern-draw-image-resize-corner");
    const resizeImage = async (input: "tap" | "click") => {
      await page.locator(".cm-line").first().click();
      await page.waitForFunction("fixture.view.contentDOM.isContentEditable && fixture.view.hasFocus");
      await page.evaluate(`(() => {
        const { view } = fixture;
        const line = view.state.doc.line(1);
        view.dispatch({ selection: { anchor: ${input === "tap" ? "line.to" : "line.from"}, head: line.to } });
        view.focus();
      })()`);
      assert.equal(await page.evaluate("fixture.view.hasFocus"), true);
      const beforeImage = await page.evaluate("fixture.view.state.doc.toString()");
      await sourceImage[input]();
      await handle.waitFor({ state: "visible" });
      await page.waitForFunction(`!fixture.view.hasFocus && !fixture.view.contentDOM.isContentEditable && fixture.view.state.selection.main.empty
        && document.activeElement.classList.contains("modern-draw-image-focused")`);
      await page.keyboard.type("x");
      assert.ok(await page.evaluate((before) => (window as any).fixture.view.state.doc.toString() === before, beforeImage),
        "typing with an image selected must leave the note text intact");
      await handle.evaluate((target) => {
        const bounds = target.getBoundingClientRect();
        for (const [type, delta] of [["pointerdown", 0], ["pointermove", 35], ["pointerup", 35]] as const) {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, isPrimary: true, pointerId: 64, pointerType: "touch",
            button: 0, buttons: type === "pointerup" ? 0 : 1,
            clientX: bounds.left + bounds.width / 2 + delta, clientY: bounds.top + bounds.height / 2
          }));
        }
      });
    };
    await resizeImage("tap");
    assert.equal(await page.evaluate("fixture.ink.floatingImages[0].width"), 130);

    const drag = await sourceImage.evaluate((target) => {
      const { view, ink } = (window as any).fixture;
      const rect = target.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const scrollStart = [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop];
      const before = ink.floatingImages[0];
      const gesture = {
        touch(type: string, touchType: string) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          const contact = { identifier: 64, clientX: x, clientY: y, target, touchType };
          Object.assign(event, { changedTouches: [contact], touches: type === "touchend" ? [] : [contact] });
          return target.dispatchEvent(event);
        },
        pointer(type: string, dx: number, dy: number) {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, isPrimary: true, pointerType: "pen", pointerId: 64,
            clientX: x + dx, clientY: y + dy, button: 0, buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1
          }));
        }
      };
      const pencilTouchStart = gesture.touch("touchstart", "stylus");
      gesture.pointer("pointerdown", 0, 0);
      const pencilTouchMove = gesture.touch("touchmove", "stylus");
      gesture.pointer("pointermove", 24, 35);
      gesture.pointer("pointerup", 24, 35);
      gesture.touch("touchend", "stylus");
      const moved = ink.floatingImages[0];
      gesture.pointer("pointerdown", 0, 0);
      gesture.pointer("pointermove", 12, 12);
      gesture.pointer("pointercancel", 12, 12);
      const fingerTouchStart = gesture.touch("touchstart", "direct");
      gesture.touch("touchend", "direct");
      return { pencilTouchStart, pencilTouchMove, fingerTouchStart, delta: [moved.x - before.x, moved.y - before.y],
        canceled: ink.floatingImages[0].x === moved.x && ink.floatingImages[0].y === moved.y,
        scroll: [view.scrollDOM.scrollLeft - scrollStart[0], view.scrollDOM.scrollTop - scrollStart[1]] };
    });
    assert.deepEqual(drag, { pencilTouchStart: false, pencilTouchMove: false, fingerTouchStart: true,
      delta: [24, 35], canceled: true, scroll: [0, 0] });

    const deleteSelection = page.getByRole("button", { name: "Delete selection", exact: true });
    const palette = page.getByRole("button", { name: "Change selected ink color", exact: true });
    const undo = page.getByRole("button", { name: "Undo ink", exact: true });
    const redo = page.getByRole("button", { name: "Redo ink", exact: true });
    const lasso = page.locator('.modern-draw-toolbar [data-tool="lasso"]');
    await sourceImage.tap();
    await deleteSelection.waitFor();
    await palette.waitFor({ state: "hidden" });
    await deleteSelection.tap();
    assert.equal(await page.evaluate("fixture.ink.floatingImages.length"), 0);
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "");
    await deleteSelection.waitFor({ state: "hidden" });
    await undo.tap();
    assert.equal(await page.evaluate("fixture.ink.floatingImages[0].width"), 130);
    await page.waitForSelector(".cm-line .modern-draw-floating-image img");

    const lassoImage = async (shiftKey = false) => {
      const points = await sourceImage.evaluate((image) => {
        const rect = image.getBoundingClientRect();
        const scroll = image.closest(".cm-scroller")!.getBoundingClientRect();
        const x = rect.left + rect.width / 2 - scroll.left;
        const y = rect.top + rect.height / 2 - scroll.top;
        return [[x - 8, y - 8], [x + 8, y - 8], [x + 8, y + 8], [x - 8, y + 8], [x - 8, y - 8]];
      });
      await penPath(points, shiftKey);
      await deleteSelection.waitFor();
    };
    await lasso.tap();
    await lassoImage();
    await palette.waitFor({ state: "hidden" });
    await deleteSelection.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      for (const type of ["pointerdown", "pointercancel", "pointerup"]) {
        button.dispatchEvent(new PointerEvent(type, { pointerId: 68, pointerType: "pen", isPrimary: true,
          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
      }
    });
    assert.equal(await page.evaluate("fixture.ink.floatingImages.length"), 1);
    await deleteSelection.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      for (const type of ["pointerdown", "pointerup"]) {
        button.dispatchEvent(new PointerEvent(type, { pointerId: 69, pointerType: "pen", isPrimary: true,
          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
      }
    });
    assert.equal(await page.evaluate("fixture.ink.floatingImages.length"), 0);
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "");
    await undo.tap();
    assert.equal(await page.evaluate("fixture.ink.floatingImages[0].width"), 130);
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "![[crop.png]]");
    await redo.tap();
    assert.equal(await page.evaluate("fixture.ink.floatingImages.length"), 0);
    await undo.tap();

    await page.evaluate("fixture.ink.commitFloatingImages([])");
    await page.waitForFunction("document.querySelector('.cm-line .image-embed:not(.modern-draw-floating-image)')");
    await lassoImage();
    await palette.waitFor({ state: "hidden" });
    await deleteSelection.tap();
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "");
    await sourceImage.waitFor({ state: "detached" });
    await undo.tap();
    await sourceImage.waitFor();

    const textPath = await page.evaluate<number[][]>(`(() => {
      const { view } = fixture;
      const viewport = view.scrollDOM.getBoundingClientRect();
      const { from, to } = view.state.doc.line(3);
      const x1 = view.coordsForChar(from).left - viewport.left - 1;
      const x2 = view.coordsForChar(to - 1).right - viewport.left + 1;
      const { top, bottom } = view.coordsForChar(from);
      const y = (top + bottom) / 2 - viewport.top;
      return [[x1, y - 3], [x2, y - 3], [x2, y + 3], [x1, y + 3], [x1, y - 3]];
    })()`);
    await penPath(textPath);
    await deleteSelection.waitFor();
    await palette.waitFor({ state: "hidden" });
    await deleteSelection.tap();
    assert.equal(await page.evaluate("fixture.view.state.doc.line(3).text"), "");
    assert.equal(await page.evaluate("fixture.view.state.doc.line(4).text"), "test line");
    await undo.tap();
    const y = textPath[0][1];
    await page.locator('.modern-draw-toolbar [data-tool="pen"]').tap();
    assert.equal(await penPath([[315, y], [330, y], [345, y]]), 1);
    const mixedStroke = await page.evaluate("fixture.ink.strokes.at(-1).id");
    await lasso.tap();
    await penPath(textPath);
    await lassoImage(true);
    await penPath([[306, y - 8], [354, y - 8], [354, y + 8], [306, y + 8], [306, y - 8]], true);
    await palette.waitFor();
    await deleteSelection.tap();
    assert.deepEqual(await page.evaluate("[fixture.view.state.doc.line(3).text, fixture.view.state.doc.line(8).text]"), ["", ""]);
    assert.equal(await page.evaluate((id) => (window as any).fixture.ink.strokes.some((stroke: { id: string }) => stroke.id === id), mixedStroke), false);
    await undo.tap();
    assert.deepEqual(await page.evaluate("[fixture.view.state.doc.line(3).text, fixture.view.state.doc.line(8).text]"), ["test line", "![[crop.png]]"]);
    assert.equal(await page.evaluate((id) => (window as any).fixture.ink.strokes.some((stroke: { id: string }) => stroke.id === id), mixedStroke), true);

    await page.locator('.modern-draw-toolbar [data-tool="select"]').tap();
    await resizeImage("click");
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "![[crop.png|135]]");
    await sourceImage.click();
    await deleteSelection.waitFor();
    await deleteSelection.tap();
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "");
    await page.waitForFunction("fixture.view.contentDOM.isContentEditable");
    await undo.tap();
    assert.equal(await page.evaluate("fixture.view.state.doc.line(8).text"), "![[crop.png|135]]");
    await sourceImage.click();
    await deleteSelection.waitFor();
    await page.locator(".cm-line").first().click();
    await page.waitForFunction("fixture.view.contentDOM.isContentEditable && fixture.view.hasFocus && !document.querySelector('.modern-draw-image-focused')");
    await deleteSelection.waitFor({ state: "hidden" });
    const centered = page.getByRole("button", { name: "Centered text canvas; switch to left" });
    const left = page.getByRole("button", { name: "Left text canvas; switch to centered" });
    const marginGuide = page.locator(".modern-draw-margin-guide");
    await marginGuide.waitFor({ state: "hidden" });
    await page.evaluate(`fixture.ink.append({
      id: "left-margin", tool: "pen", color: "#123456", width: 2, opacity: 1, horizontalOrigin: 0,
      anchor: {pos: 0, lineText: fixture.view.state.doc.line(1).text}, points: [{x: -56, y: 8, pressure: 0.5}]
    });`);
    await centered.tap();
    await left.waitFor();
    assert.equal(await page.evaluate("fixture.noteViews.load('Test.md').layout"), "left");
    assert.equal(await page.evaluate("fixture.savedLayout('Test.md')"), undefined);
    await page.waitForFunction("fixture.view.scrollDOM.classList.contains('modern-draw-left-overflow')");
    await marginGuide.waitFor();
    await page.waitForFunction(`(() => {
      const guide = document.querySelector(".modern-draw-margin-guide");
      return guide.getBoundingClientRect().right <= fixture.view.scrollDOM.getBoundingClientRect().left;
    })()`);
    await page.evaluate("fixture.view.scrollDOM.scrollTop = 0");
    await page.waitForFunction("fixture.painted.has('left-margin')");
    const pageTops = `(() => ({
      ink: fixture.painted.get("left-margin"),
      guide: fixture.view.dom.querySelector(".modern-draw-margin-guide").getBoundingClientRect().top,
      text: fixture.layout().text.top,
      image: fixture.view.contentDOM.querySelector(".image-embed img").getBoundingClientRect().top
    }))()`;
    const expandedTops = await page.evaluate<Record<string, number>>(pageTops);
    const properties = page.locator(".metadata-container");
    await properties.evaluate(element => element.classList.add("is-collapsed"));
    await page.waitForFunction(`${pageTops}.ink < ${expandedTops.ink} - 30`);
    const collapsedTops = await page.evaluate<Record<string, number>>(pageTops);
    for (const part of Object.keys(expandedTops)) {
      assert.ok(Math.abs(collapsedTops[part] - expandedTops[part] + 32) < 2,
        JSON.stringify({ part, expandedTops, collapsedTops }));
    }
    await properties.evaluate(element => element.classList.remove("is-collapsed"));
    await page.waitForFunction(`Math.abs(${pageTops}.ink - ${expandedTops.ink}) < 2`);
    const pan = await page.evaluate(async () => {
      const { view, layout } = (window as any).fixture;
      const { scrollDOM, contentDOM } = view;
      const guide = view.dom.querySelector(".modern-draw-margin-guide") as HTMLElement;
      const viewportLeft = scrollDOM.getBoundingClientRect().left;
      const guideAtStart = guide.getBoundingClientRect();
      const pageLeft = contentDOM.getBoundingClientRect().left;
      const headerAtStart = layout();
      const home = scrollDOM.scrollLeft;
      const leftAvailable = home;
      const rightAvailable = scrollDOM.scrollWidth - scrollDOM.clientWidth - home;
      scrollDOM.scrollLeft = home - 110;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const headerPannedLeft = layout();
      const shiftWhenPanningLeft = contentDOM.getBoundingClientRect().left - pageLeft;
      const guideWhenPanningLeft = guide.getBoundingClientRect().left;
      scrollDOM.scrollLeft = home + 110;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const headerPannedRight = layout();
      const shiftWhenPanningRight = contentDOM.getBoundingClientRect().left - pageLeft;
      const result = { pageLeft, shiftWhenPanningLeft, shiftWhenPanningRight, leftAvailable, rightAvailable,
        opacity: Number(getComputedStyle(guide).opacity), guideWidth: guideAtStart.width, guideWhenPanningLeft,
        guideRightAtStart: guideAtStart.right, guideRightWhenPanningRight: guide.getBoundingClientRect().right, viewportLeft,
        viewportWidth: scrollDOM.clientWidth,
        titleShift: [headerPannedLeft.title.left - headerAtStart.title.left, headerPannedRight.title.left - headerAtStart.title.left],
        propertiesShift: [headerPannedLeft.properties.left - headerAtStart.properties.left, headerPannedRight.properties.left - headerAtStart.properties.left] };
      scrollDOM.scrollLeft = home;
      return result;
    });
    assert.ok(pan.leftAvailable >= pan.viewportWidth - 1);
    assert.ok(pan.rightAvailable >= pan.viewportWidth - 1);
    assert.equal(pan.shiftWhenPanningLeft, 110);
    assert.equal(pan.shiftWhenPanningRight, -110);
    assert.deepEqual(pan.titleShift, [110, -110]);
    assert.deepEqual(pan.propertiesShift, [110, -110]);
    assert.equal(pan.guideWidth, 1);
    assert.equal(pan.opacity, 0.15);
    assert.ok(pan.guideRightAtStart <= pan.viewportLeft);
    assert.ok(pan.viewportLeft - pan.guideRightAtStart <= 2);
    assert.ok(pan.guideWhenPanningLeft > pan.viewportLeft);
    assert.ok(pan.guideRightWhenPanningRight <= pan.viewportLeft);
    for (const horizontalPan of [-130, 140]) {
      const before = await page.evaluate<{ y: number; zoom: number }>(`(() => {
        const { view, zoom } = fixture;
        view.scrollDOM.scrollLeft += ${horizontalPan};
        return { y: view.scrollDOM.scrollTop, zoom: zoom() };
      })()`);
      await left.tap();
      await centered.waitFor();
      await marginGuide.waitFor({ state: "hidden" });
      await page.waitForFunction("Math.abs(fixture.view.scrollDOM.scrollLeft - fixture.view.scrollDOM.clientWidth) <= 1");
      assert.equal(await page.evaluate("fixture.view.scrollDOM.scrollTop"), before.y);
      assert.equal(await page.evaluate("fixture.zoom()"), before.zoom);
      await centered.tap();
      await left.waitFor();
    }
    await page.waitForFunction((pageLeft) => (window as any).fixture.view.contentDOM.getBoundingClientRect().left === pageLeft, pan.pageLeft);
    await left.tap();
    await centered.waitFor();
    await page.waitForFunction("Math.abs(fixture.view.scrollDOM.scrollLeft - fixture.view.scrollDOM.clientWidth) <= 1");
    const centerPan = await page.evaluate(`(async () => {
      const {view, layout} = fixture;
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const home = view.scrollDOM.scrollLeft;
      const start = layout();
      const positions = [];
      for (const dx of [-110, 110]) {
        view.scrollDOM.scrollLeft = home + dx;
        await settle();
        const panned = layout();
        positions.push(["title", "properties", "text"].map(part => panned[part].left - start[part].left));
      }
      return positions;
    })()`);
    assert.deepEqual(centerPan, [[110, 110, 110], [-110, -110, -110]]);
    await centered.tap();
    await left.waitFor();

    const leftEdge = `(() => {
      const { viewport, text } = fixture.layout();
      return (viewport.left - text.left) / fixture.zoom();
    })()`;
    const assertTabKeepsPan = async () => {
      const before: number = await page.evaluate(leftEdge);
      const widths = await page.evaluate(async () => {
        const leaf = document.querySelector<HTMLElement>(".workspace-leaf")!;
        const extent = leaf.querySelector<HTMLElement>(".modern-draw-extent")!;
        const shownWidth = extent.style.width;
        leaf.hidden = true;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const hiddenWidth = extent.style.width;
        leaf.hidden = false;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { shownWidth, hiddenWidth };
      });
      assert.equal(widths.hiddenWidth, widths.shownWidth);
      const after: number = await page.evaluate(leftEdge);
      assert.ok(Math.abs(after - before) < 2, `Expected ${before} at the left edge after switching tabs, got ${after}`);
    };
    await page.evaluate("fixture.view.scrollDOM.scrollLeft += 109");
    await assertTabKeepsPan();
    await page.evaluate("fixture.view.scrollDOM.scrollLeft -= 109");
    const guideX = () => marginGuide.evaluate(element => {
      const scroller = (window as any).fixture.view.scrollDOM;
      return element.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
    });
    const assertLeftZoom = async (zoom: number, expectedX: number, anchor: "edge" | "rule" | "text" = "edge") => {
      await page.waitForFunction(`Math.abs(fixture.view.scaleX - ${zoom}) < 0.005`);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const actualX: number = anchor === "rule" ? await guideX()
        : await page.evaluate(anchor === "text" ? "fixture.layout().text.left" : leftEdge);
      assert.ok(Math.abs(actualX - expectedX) <= 2, `At ${zoom}x, expected ${anchor} at ${expectedX}, got ${actualX}`);
      const rule = await marginGuide.evaluate(element => {
        const { view } = (window as any).fixture;
        const rule = element.getBoundingClientRect();
        const layer = element.parentElement!.getBoundingClientRect();
        return { width: rule.width, topGap: rule.top - view.documentTop, bottomGap: rule.bottom - layer.bottom };
      });
      assert.ok(Math.abs(rule.width - 1) < 0.08, JSON.stringify({ zoom, rule }));
      assert.ok(Math.abs(rule.topGap) < 0.25 && Math.abs(rule.bottomGap) < 0.25, JSON.stringify({ zoom, rule }));
    };
    const homeX: number = await page.evaluate("fixture.layout().text.left");
    await page.getByRole("button", { name: "Zoom out", exact: true }).tap();
    await assertLeftZoom(0.9, homeX, "text");
    await page.getByRole("button", { name: "Reset zoom", exact: true }).tap();
    await assertLeftZoom(1, homeX, "text");

    await page.evaluate("fixture.view.scrollDOM.scrollLeft -= 110");
    const pannedLeftRuleX = await guideX();
    assert.ok(pannedLeftRuleX > 1);
    await page.locator(".cm-scroller").dispatchEvent("wheel", { ctrlKey: true, deltaY: 80, clientX: 600, clientY: 300 });
    await assertLeftZoom(0.9, pannedLeftRuleX, "rule");
    await page.getByRole("button", { name: "Reset zoom", exact: true }).tap();
    await assertLeftZoom(1, pannedLeftRuleX, "rule");
    await touch("touchStart", points(35));
    await touch("touchMove", points(70));
    await assertLeftZoom(2, pannedLeftRuleX, "rule");
    await touch("touchMove", points(35));
    await touch("touchEnd", []);
    await assertLeftZoom(1, pannedLeftRuleX, "rule");

    await page.evaluate(`(() => {
      const { scrollDOM } = fixture.view;
      scrollDOM.scrollLeft = scrollDOM.scrollWidth - scrollDOM.clientWidth;
    })()`);
    const pannedRightX: number = await page.evaluate(leftEdge);
    await touch("touchStart", points(70));
    await touch("touchMove", points(35));
    await assertLeftZoom(0.5, pannedRightX);
    await touch("touchMove", points(35, 365));
    await touch("touchEnd", []);
    await assertLeftZoom(0.5, pannedRightX - 70);
    await assertTabKeepsPan();
    await page.getByRole("button", { name: "Reset zoom", exact: true }).tap();
    await assertLeftZoom(1, pannedRightX - 70);

    await page.locator('.modern-draw-toolbar [aria-label="Zoom in"]').tap();
    await page.waitForFunction("fixture.zoom() > 1");
    const remembered = await page.evaluate("fixture.zoom()");
    await page.evaluate("fixture.openNote('Another.md')");
    await page.waitForFunction("fixture.zoom() === 1");
    await centered.waitFor();
    assert.equal(await page.evaluate("fixture.savedLayout('Another.md')"), undefined);
    await page.evaluate("fixture.notes.delete('Test.md'); fixture.openNote('Test.md')");
    assert.equal(await page.evaluate("fixture.zoom()"), remembered);
    await left.waitFor();
    await page.evaluate("fixture.sync.deviceName = 'iPad'; fixture.openNote('Another.md')");
    await centered.waitFor();
    await page.evaluate("fixture.openNote('Test.md')");
    await page.waitForFunction("fixture.noteViews.load('Test.md').layout === 'center'");
    assert.equal(await page.evaluate("fixture.zoom()"), 1);
    await page.getByRole("button", { name: "Zoom out", exact: true }).tap();
    assert.equal(await page.evaluate("fixture.zoom()"), 0.9);
    await page.evaluate(`(() => {
      const drawing = fixture.notes.get("Test.md");
      drawing.applySynced({...drawing.data(), canvasLayout: "left"}, true);
    })()`);
    await centered.waitFor();
    await page.evaluate("fixture.sync.deviceName = 'Desktop'; fixture.openNote('Another.md')");
    await page.evaluate("fixture.openNote('Test.md')");
    await left.waitFor();
    assert.equal(await page.evaluate("fixture.zoom()"), remembered);

    await page.evaluate("fixture.openNote('Legacy Left.md')");
    await page.waitForFunction(`fixture.noteViews.load('Legacy Left.md').layout === 'left'
      && Math.abs(fixture.view.scrollDOM.scrollLeft - fixture.view.scrollDOM.clientWidth) <= 1`);
    await left.waitFor();
    await page.evaluate("fixture.openNote('Test.md')");
    await page.waitForFunction((expected) => (window as any).fixture.zoom() === expected, remembered);

    await page.locator('.modern-draw-toolbar [data-tool="select"]').tap();
    await page.waitForFunction("fixture.view.contentDOM.isContentEditable");
    assert.equal(await page.evaluate(`(() => {
      const title = document.querySelector(".inline-title");
      title.focus({preventScroll: true});
      return document.activeElement === title;
    })()`), true);
    await page.setViewportSize({ width: 340, height: 220 });
    await preset.dblclick();
    const dialog = page.getByRole("dialog", { name: "Edit pen preset" });
    await dialog.waitFor();
    const popover = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const swatch = element.querySelector(".modern-draw-palette button")!.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, focused: document.activeElement === element,
        swatchWidth: swatch.width, swatchHeight: swatch.height };
    });
    assert.ok(popover.left >= 0 && popover.top >= 0 && popover.right <= 340 && popover.bottom <= 220, JSON.stringify(popover));
    assert.equal(popover.focused, true);
    assert.equal(popover.swatchWidth, popover.swatchHeight);

    await page.setViewportSize({ width: 800, height: 640 });
    const importedNote = await page.evaluate(`(async () => {
      const { view } = fixture;
      const source = "\\n".repeat(7) + "![[crop.png]]" + "\\n".repeat(170);
      fixture.openNote("Imported.md");
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } });
      const settle = async () => {
        for (let index = 0; index < 4; index++) await new Promise(resolve => requestAnimationFrame(resolve));
      };
      await settle();
      const ink = fixture.notes.get("Imported.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const doc = view.state.doc;
      const root = { pos: doc.line(8).from, lineText: doc.line(8).text };
      const pen = { tool: "pen", width: 3, color: "#181818", opacity: 1, horizontalOrigin: 0,
        points: [{ x: 250, y: 200, pressure: 0.5 }, { x: 275, y: 250, pressure: 0.5 }] };
      const imported = { ...pen, id: "imported-stroke", rendering: "onenote", anchor: root };
      const legacy = { ...pen, id: "legacy-pencil", stylus: true, anchor: { pos: doc.length, lineText: "" } };
      ink.setCanvasLayout("left");
      ink.commitState([imported, legacy], [{ id: "import-image-fixture", source: "crop.png", anchor: root,
        occurrence: 0, x: 250, y: 200, width: 95 }]);
      fixture.noteViews.saveLayout("Imported.md", "left");
      surface.setActiveTool("pen");
      surface.setZoom(0.32);
      await settle();
      view.scrollDOM.scrollTop = 3850;
      await settle();
      const viewport = view.scrollDOM.getBoundingClientRect();
      const x = viewport.left + 240;
      const y = viewport.top + 100;
      const write = async (pointerId) => {
        for (const [type, dx, dy] of [["pointerdown", 0, 0], ["pointermove", 16, 9], ["pointerup", 22, 12]]) {
          view.scrollDOM.dispatchEvent(new PointerEvent(type, { pointerType: "pen", pointerId,
            isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, pressure: 0.5,
            bubbles: true, cancelable: true, clientX: x + dx, clientY: y + dy }));
        }
        await settle();
        return ink.strokes.at(-1);
      };
      const fresh = await write(46);
      const firstPoint = surface.toCanvasPoints(fresh)[0];
      const positionError = Math.hypot(firstPoint.x + viewport.left - x, firstPoint.y + viewport.top - y);
      const offsets = () => {
        const zoom = fixture.zoom();
        const base = surface.toCanvasPoints(imported)[0];
        const view = surface.view;
        const image = view.dom.querySelector(".modern-draw-floating-image img:not([hidden] *)").getBoundingClientRect();
        const top = view.scrollDOM.getBoundingClientRect().top;
        return [fresh, legacy].map(stroke => (surface.toCanvasPoints(stroke)[0].y - base.y) / zoom)
          .concat((image.top - top - base.y) / zoom);
      };
      const baseline = offsets();
      const samples = [];
      for (const zoom of [0.24, 0.45, 0.6, 0.32]) {
        surface.setZoom(zoom, y);
        await settle();
        samples.push({ zoom, offsets: offsets() });
      }
      const writing = [];
      for (const [id, beforeZoom] of [[47, 0.32], [48, 1.6]]) {
        surface.setZoom(beforeZoom, y);
        await settle();
        const stroke = await write(id);
        const first = stroke.points[0];
        const last = stroke.points.at(-1);
        const start = surface.toCanvasPoints(stroke)[0];
        const current = view.scrollDOM.getBoundingClientRect();
        writing.push({ id: stroke.id, zoom: fixture.zoom(), width: stroke.width, height: last.y - first.y,
          error: Math.hypot(start.x + current.left - x, start.y + current.top - y) });
      }
      surface.setZoom(0.5);
      const endRoom = async (bottom) => {
        for (let i = 0; i < 2; i++) {
          await settle();
          view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
        }
        await settle();
        const viewport = view.scrollDOM.getBoundingClientRect();
        return { blank: viewport.bottom - bottom(), viewport: viewport.height };
      };
      ink.commitState([], []);
      const textRoom = await endRoom(() => view.documentTop + view.lineBlockAt(doc.length).bottom);
      ink.commitState([legacy], []);
      const inkRoom = await endRoom(() => view.scrollDOM.getBoundingClientRect().top
        + surface.toCanvasPoints(legacy).at(-1).y + legacy.width * fixture.zoom() / 2);
      ink.commitState([legacy], [{ id: "import-image-fixture", source: "crop.png", anchor: root,
        occurrence: 0, x: 250, y: 5200, width: 95 }]);
      const imageRoom = await endRoom(() => view.dom.querySelector(".modern-draw-floating-image img:not([hidden] *)")
        .getBoundingClientRect().bottom);
      const guide = view.dom.querySelector(".modern-draw-margin-guide");
      const { scrollDOM } = view;
      const visibleBottom = scrollDOM.getBoundingClientRect().top + (scrollDOM.clientTop + scrollDOM.clientHeight) * fixture.zoom();
      const guideEndGap = visibleBottom - guide.getBoundingClientRect().bottom;
      return { freshLine: fresh.anchor.pos, importLine: root.pos, positionError, baseline, samples, writing,
        rooms: [textRoom, inkRoom, imageRoom], guideEndGap, sameDocument: view.state.doc.toString() === source };
    })()`) as { freshLine: number; importLine: number; positionError: number; baseline: number[];
      samples: { zoom: number; offsets: number[] }[];
      writing: { id: string; zoom: number; width: number; height: number; error: number }[];
      rooms: { blank: number; viewport: number }[]; guideEndGap: number; sameDocument: boolean };
    assert.equal(importedNote.freshLine, importedNote.importLine);
    assert.ok(importedNote.positionError < 2, JSON.stringify(importedNote));
    assert.ok(Math.abs(importedNote.baseline[1] - 170 * 24) < 2, JSON.stringify(importedNote));
    for (const sample of importedNote.samples) {
      assert.ok(sample.offsets.every((offset, index) => Math.abs(offset - importedNote.baseline[index]) < 2),
        JSON.stringify(importedNote));
    }
    const [zoomedOut, zoomedIn] = importedNote.writing;
    assert.notEqual(zoomedOut.id, zoomedIn.id);
    assert.equal(zoomedOut.width, zoomedIn.width);
    assert.equal(zoomedOut.zoom, 0.32);
    assert.equal(zoomedIn.zoom, 1.6);
    for (const stroke of importedNote.writing) {
      assert.ok(Math.abs(stroke.height * stroke.zoom - 12) < 0.05 && stroke.error < 2, JSON.stringify(stroke));
    }
    for (const room of importedNote.rooms) {
      assert.ok(room.blank >= room.viewport - 3, JSON.stringify(importedNote.rooms));
    }
    assert.ok(Math.abs(importedNote.guideEndGap) < 2, JSON.stringify({ guideEndGap: importedNote.guideEndGap }));
    assert.equal(importedNote.sameDocument, true);

    const reload = await page.evaluate(`(async () => {
      const { view } = fixture;
      const oldText = "---\\nupdated: 9:45\\n---" + "\\n".repeat(11);
      const newText = oldText.replace("9:45", "10:44") + "\\n\\nkkk";
      fixture.openNote("Synced Note.md");
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: oldText } });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ink = fixture.notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const positions = [view.state.doc.line(4).from, view.state.doc.line(5).from, oldText.length];
      const pen = { tool: "pen", stylus: true, width: 3, color: "#181818", opacity: 1, horizontalOrigin: 0,
        points: [{ x: 65, y: 5, pressure: 0.5 }, { x: 80, y: 11, pressure: 0.5 }] };
      ink.commit(positions.map((pos, i) => ({ ...pen, id: "sync-ink-" + i, anchor: { pos, lineText: "" } })));
      const prefix = oldText.indexOf("updated:");
      view.dispatch({ changes: { from: prefix, to: oldText.length, insert: newText.slice(prefix) }, userEvent: "set" });
      const afterTextSync = ink.strokes.map(stroke => stroke.anchor);
      const saved = ink.data();
      ink.applySynced(saved, true);
      const afterSidecarSync = ink.strokes.map(stroke => stroke.anchor);
      const textBelow = view.state.doc.line(view.state.doc.lines).text;
      view.dispatch({ changes: { from: 0, to: newText.length, insert: newText.replace("10:44", "100:44") + "\\nEnd" } });
      const afterFullReload = ink.strokes.map(stroke => stroke.anchor);
      surface.setActiveTool("pen");
      surface.applyColor("#6d28d9");
      view.scrollDOM.scrollTop = 0;
      const viewport = view.scrollDOM.getBoundingClientRect();
      const dispatch = (type, dx) => view.scrollDOM.dispatchEvent(new PointerEvent(type, {
        pointerId: 71, pointerType: "pen", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
        clientX: viewport.left + 160 + dx, clientY: viewport.top + 110, pressure: 0.5, bubbles: true, cancelable: true
      }));
      dispatch("pointerdown", 0);
      dispatch("pointermove", 4);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const paintedDuringTap = surface.doubleTap.tracking &&
        Boolean(fixture.vector.querySelector('path[stroke="#6d28d9"], path[fill="#6d28d9"]'));
      dispatch("pointerup", 4);
      surface.doubleTap.reset();
      return { positions, afterTextSync, afterSidecarSync, afterFullReload, paintedDuringTap, textBelow };
    })()`) as { positions: number[]; afterTextSync: { pos: number; lineText: string }[];
      afterSidecarSync: { pos: number; lineText: string }[]; afterFullReload: { pos: number; lineText: string }[];
      paintedDuringTap: boolean; textBelow: string };
    const expectedAnchors = reload.positions.map(pos => ({ pos: pos + 1, lineText: "" }));
    assert.deepEqual(reload.afterTextSync, expectedAnchors);
    assert.deepEqual(reload.afterSidecarSync, expectedAnchors);
    assert.deepEqual(reload.afterFullReload, reload.positions.map(pos => ({ pos: pos + 2, lineText: "" })));
    assert.equal(reload.textBelow, "kkk");
    assert.equal(reload.paintedDuringTap, true);

    const clip = await page.evaluate(`(async () => {
      const {view, notes} = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      surface.setZoom(2.5);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const viewport = view.scrollDOM.getBoundingClientRect();
      const pos = view.state.doc.line(4).from;
      const stroke = { id: "resolution", tool: "pen", stylus: true, pressureSensitive: false,
        width: 4, color: "#ff00ff", opacity: 1, horizontalOrigin: surface.horizontalOriginWorld(),
        anchor: { pos, lineText: "" }, points: [] };
      const {x, y, scale} = surface.strokeTransform(stroke);
      stroke.points = [295, 345, 395].map(px => ({x: (px - x) / scale, y: (245.2 - y) / scale, pressure: 0.5}));
      ink.commit([stroke], false);
      return {x: Math.floor(viewport.left + 341), y: Math.floor(viewport.top + 233), width: 8, height: 24};
    })()`) as { x: number; y: number; width: number; height: number };
    assert.deepEqual(await page.evaluate(() => {
      const scroll = getComputedStyle(document.querySelector(".cm-scroller")!);
      const ink = getComputedStyle(document.querySelector(".modern-draw-note-ink")!);
      return { zoom: scroll.zoom, scrollTransform: scroll.transform, inkTransform: ink.transform };
    }), { zoom: "2.5", scrollTransform: "none", inkTransform: "none" });
    await page.waitForSelector('[data-stroke-id="resolution"] path[fill="#ff00ff"]', { state: "attached" });
    const readInkEdge = async (area: typeof clip, sampleWholeClip = false) => {
      const raster = await page.screenshot({ clip: area, scale: "device" });
      return page.evaluate(async ({ encoded, sampleWholeClip }) => {
        const image = new Image();
        image.src = "data:image/png;base64," + encoded;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const pixels = sampleWholeClip
          ? context.getImageData(0, 0, canvas.width, canvas.height).data
          : context.getImageData(Math.floor(canvas.width / 2), 0, 1, canvas.height).data;
        const greens = Array.from({ length: pixels.length / 4 }, (_, index) => pixels[index * 4 + 1]);
        return { height: canvas.height, pureInk: greens.filter(value => value < 10).length,
          blended: greens.filter(value => value >= 10 && value < 245).length };
      }, { encoded: raster.toString("base64"), sampleWholeClip });
    };
    const edge = await readInkEdge(clip);
    assert.equal(edge.height, 72);
    assert.ok(edge.pureInk >= 28 && edge.pureInk <= 31, JSON.stringify(edge));
    assert.ok(edge.blended <= 2, JSON.stringify(edge));

    const zoomedRules = await page.evaluate(`(async () => {
      const { view, noteViews, notes } = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const scroller = view.scrollDOM;
      const rule = view.dom.querySelector(".modern-draw-margin-guide");
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      noteViews.saveLayout("Synced Note.md", "left");
      scroller.style.borderTop = "2px solid transparent";
      await settle();
      const stroke = ink.strokes[0];
      const samples = [];
      for (const zoom of [2.5, 0.65, 1.7]) {
        surface.setZoom(zoom);
        await settle();
        for (const pan of [-120, -50, 65]) {
          scroller.scrollLeft = surface.workspaceSideRoom + pan;
          scroller.scrollTop = 14;
          await settle();
          const box = rule.getBoundingClientRect();
          const layer = rule.parentElement.getBoundingClientRect();
          const layout = fixture.layout();
          const inkX = surface.toCanvasPoints(stroke)[0].x + layout.viewport.left;
          samples.push({ zoom, width: box.width, top: box.top - view.documentTop, bottom: box.bottom - layer.bottom,
            offsets: [layout.title.left - box.left, layout.properties.left - box.left,
              (inkX - layout.text.left) / zoom] });
        }
      }
      return samples;
    })()`) as { zoom: number; width: number; top: number; bottom: number; offsets: number[] }[];
    for (const rule of zoomedRules) {
      assert.ok(Math.abs(rule.width - 1) < 0.08, JSON.stringify(rule));
      assert.ok(Math.abs(rule.top) < 0.25 && Math.abs(rule.bottom) < 0.25, JSON.stringify(rule));
      assert.ok(rule.offsets.every((offset, index) => Math.abs(offset - zoomedRules[0].offsets[index]) < 0.7),
        JSON.stringify({ rule, expected: zoomedRules[0].offsets }));
    }

    const recoveredZoom = await page.evaluate(`(async () => {
      const { view, controller, notes } = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const target = view.scrollDOM;
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      surface.setZoom(2.5);
      controller.updateSettings({...controller.settings, penOnly: false});
      surface.setActiveTool("pen");
      await settle();
      const bounds = target.getBoundingClientRect();
      const first = { identifier: 81, clientX: bounds.left + 200, clientY: bounds.top + 90, target };
      const second = { ...first, identifier: 82, clientX: first.clientX + 100 };
      const touch = (type, changedTouches, touches) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, {changedTouches, touches});
        target.dispatchEvent(event);
      };
      const count = ink.strokes.length;
      target.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 81,
        button: 0, buttons: 1, clientX: first.clientX, clientY: first.clientY
      }));
      const hadStroke = Boolean(surface.activeStroke);
      touch("touchstart", [first], [first]);
      touch("touchstart", [second], [first, second]);
      const closer = { ...second, clientX: first.clientX + 70 };
      touch("touchmove", [closer], [first, closer]);
      touch("touchend", [first, closer], []);
      await settle();
      const contraction = surface.noteZoom;
      surface.setZoom(2.5);
      surface.setActiveTool("select");
      await settle();
      touch("touchstart", [first, second], [first, second]);
      const farther = { ...second, clientX: first.clientX + 155 };
      touch("touchmove", [farther], [first, farther]);
      view.dom.querySelector('[aria-label="Zoom out"]').click();
      touch("touchend", [first, farther], []);
      await settle();
      return {hadStroke, savedUnwantedStroke: ink.strokes.length !== count, contraction, afterButton: surface.noteZoom};
    })()`);
    assert.deepEqual(recoveredZoom, { hadStroke: true, savedUnwantedStroke: false, contraction: 1.75, afterButton: 2.4 });

    await page.addStyleTag({ content: `
      .test-note-chrome::-webkit-scrollbar { width: 12px; height: 8px; }
      .test-note-chrome::-webkit-scrollbar-thumb { border: 3px solid transparent; }
    ` });
    const zoomChrome = await page.evaluate(`(async () => {
      const { view, notes, layout } = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const scroller = view.scrollDOM;
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      surface.setZoom(1);
      await settle();
      scroller.classList.add("test-note-chrome");
      scroller.style.paddingTop = "32px";
      surface.measureNoteChrome();
      surface.updateNoteWidth();
      scroller.scrollTop = 0;
      scroller.scrollLeft = surface.workspaceSideRoom - 70;
      await settle();
      const sizes = [];
      for (const zoom of [1, 0.1, 2.5, 1]) {
        surface.setZoom(zoom);
        await settle();
        const {title, properties, text} = layout();
        const track = getComputedStyle(scroller, "::-webkit-scrollbar");
        const thumb = getComputedStyle(scroller, "::-webkit-scrollbar-thumb");
        sizes.push({
          zoom, title, properties, text, scroll: scroller.scrollTop,
          verticalBar: (parseFloat(track.width) || 0) * zoom,
          horizontalBar: (parseFloat(track.height) || 0) * zoom,
          thumbBorder: (parseFloat(thumb.borderLeftWidth) || 0) * zoom
        });
      }
      return sizes;
    })()`) as { zoom: number; title: Bounds; properties: Bounds; text: Bounds; scroll: number;
      verticalBar: number; horizontalBar: number; thumbBorder: number }[];
    const baseline = zoomChrome[0];
    assert.ok(baseline.verticalBar === 12 && baseline.horizontalBar === 8);
    for (const sample of zoomChrome) {
      assert.equal(sample.scroll, 0, JSON.stringify(sample));
      for (const element of ["title", "properties"] as const) {
        for (const dimension of ["width", "height"] as const) {
          assert.ok(Math.abs(sample[element][dimension] - baseline[element][dimension] * sample.zoom) < 2.5,
            JSON.stringify({ element, dimension, baseline, sample }));
        }
        assert.ok(Math.abs(sample[element].left - baseline[element].left) < 2.5, JSON.stringify(sample));
      }
      assert.ok(Math.abs(sample.title.top - baseline.title.top) < 2.5, JSON.stringify(sample));
      assert.ok(Math.abs(sample.verticalBar - baseline.verticalBar) < 0.2
        && Math.abs(sample.horizontalBar - baseline.horizontalBar) < 0.2
        && Math.abs(sample.thumbBorder - baseline.thumbBorder) < 1, JSON.stringify(sample));
    }

    const iosPinch = await page.evaluate(`(async () => {
      const { view, notes, platform } = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const scroller = view.scrollDOM;
      const guide = view.dom.querySelector(".modern-draw-margin-guide");
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      platform.isIosApp = true;
      scroller.scrollTop = 0;
      scroller.scrollLeft = surface.workspaceSideRoom - 100;
      await settle();
      const line = view.state.doc.line(2);
      const strokeOrigin = surface.horizontalOriginWorld();
      const stroke = { id: "ios-viewport-quality", tool: "pen", stylus: true, pressureSensitive: false,
        width: 4, color: "#ff00ff", opacity: 1, horizontalOrigin: strokeOrigin,
        anchor: { pos: line.from, lineText: line.text },
        points: [85, 122, 155].map(x => ({ x: strokeOrigin + x, y: 12 + (x - 85) * 0.3, pressure: 0.5 })) };
      ink.append(stroke);
      await settle();
      const measureGlyph = () => {
        const glyph = view.coordsForChar(line.from);
        return glyph && { width: glyph.right - glyph.left, height: glyph.bottom - glyph.top };
      };
      const glyphAt100 = measureGlyph();
      const bounds = scroller.getBoundingClientRect();
      const originX = guide.getBoundingClientRect().left;
      const headerAt100 = fixture.layout();
      const contacts = (spread, offset = 0) => [-1, 1].map((side, index) => ({
        identifier: index + 90, clientX: bounds.left + 290 + side * spread + offset,
        clientY: bounds.top + 110 + offset / 2, target: scroller
      }));
      const touch = (type, changedTouches, touches = changedTouches) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        scroller.dispatchEvent(Object.assign(event, { changedTouches, touches }));
      };
      const render = surface.render.bind(surface);
      const frames = [];
      surface.render = options => {
        render(options);
        if (!options?.zoomAnchor) return;
        // Simulate a late correction from the host scroll observer on each zoom frame.
        const expected = [scroller.scrollLeft, scroller.scrollTop];
        scroller.scrollLeft += 46;
        scroller.scrollTop += 70;
        const interfered = scroller.scrollLeft !== expected[0] && scroller.scrollTop !== expected[1];
        scroller.dispatchEvent(new Event("scroll"));
        const style = getComputedStyle(scroller);
        frames.push({
          zoom: surface.noteZoom, active: Boolean(surface.pinchZoom), overflow: style.overflowY,
          layoutZoom: style.zoom, scale: new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform).d,
          layout: fixture.layout(),
          interfered, scroll: [scroller.scrollLeft, scroller.scrollTop], expected,
          ruleX: guide.getBoundingClientRect().left, ruleY: guide.getBoundingClientRect().top, glyph: measureGlyph(),
          inkInsideScroller: scroller.contains(surface.canvas) && getComputedStyle(surface.inkSvg).display === "none"
        });
        const frame = frames.at(-1);
        frame.firstLine = view.documentTop;
      };
      touch("touchstart", contacts(40));
      for (const spread of [56, 74, 100, 83, 49, 29, 40]) {
        touch("touchmove", contacts(spread, (spread - 40) / 3));
        await settle();
      }
      const held = [scroller.scrollLeft, scroller.scrollTop];
      scroller.scrollLeft += 46;
      scroller.scrollTop += 70;
      scroller.dispatchEvent(new Event("scroll"));
      const afterHeldScroll = [scroller.scrollLeft, scroller.scrollTop];
      touch("touchend", contacts(40), []);
      await settle();
      surface.render = render;
      const after = {zoom: surface.noteZoom, overflow: getComputedStyle(scroller).overflowY};
      surface.setZoom(2.5);
      await settle();
      const viewport = scroller.getBoundingClientRect();
      const middle = surface.toCanvasPoints(stroke)[1];
      const iosClip = { x: Math.floor(viewport.left + middle.x - 4),
        y: Math.floor(viewport.top + middle.y - 12), width: 8, height: 24 };
      const bitmap = surface.canvas;
      const bitmapScale = bitmap.width / bitmap.getBoundingClientRect().width;
      return { frames, originX, headerAt100, glyphAt100, held, afterHeldScroll, iosClip, after, bitmapScale, dpr: devicePixelRatio };
    })()`) as { originX: number; headerAt100: Layout; frames: {
      zoom: number; active: boolean; overflow: string; interfered: boolean; scroll: number[]; expected: number[];
      layoutZoom: string; scale: number; layout: Layout;
      ruleX: number; ruleY: number; firstLine: number; glyph: { width: number; height: number }; inkInsideScroller: boolean;
    }[]; glyphAt100: { width: number; height: number }; held: number[]; afterHeldScroll: number[];
      iosClip: typeof clip; after: { zoom: number; overflow: string }; bitmapScale: number; dpr: number };
    assert.equal(iosPinch.frames.length, 8);
    for (const frame of iosPinch.frames) {
      assert.equal(frame.interfered, true, JSON.stringify(frame));
      assert.deepEqual(frame.scroll, frame.expected);
      assert.equal(frame.inkInsideScroller, true);
      assert.equal(frame.layoutZoom, "1");
      assert.ok(Math.abs(frame.scale - frame.zoom) < 0.005);
      assert.ok(Math.abs(frame.layout.title.top - iosPinch.headerAt100.title.top) < 2.5, JSON.stringify(frame));
      checkHeaderSize(frame.layout, frame.zoom, iosPinch.headerAt100);
      assert.ok(Math.abs(frame.glyph.width / iosPinch.glyphAt100.width - frame.zoom) < 0.05, JSON.stringify(frame));
      if (frame.active) assert.equal(frame.overflow, "hidden");
      assert.ok(Math.abs(frame.ruleX - iosPinch.originX) < 3
        && Math.abs(frame.ruleY - frame.firstLine) < 0.25, JSON.stringify({ frame, origin: iosPinch.originX }));
    }
    assert.deepEqual(iosPinch.afterHeldScroll, iosPinch.held);
    assert.ok(Math.abs(iosPinch.after.zoom - 1) < 0.001);
    assert.notEqual(iosPinch.after.overflow, "hidden");
    assert.ok(Math.abs(iosPinch.bitmapScale - iosPinch.dpr) < 0.01, JSON.stringify(iosPinch.bitmapScale));
    const iosEdge = await readInkEdge(iosPinch.iosClip);
    assert.ok(iosEdge.pureInk >= 28 && iosEdge.pureInk <= 33 && iosEdge.blended <= 4, JSON.stringify(iosEdge));

    const iosPan = await page.evaluate(`(async () => {
      const {view, notes, controller} = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const scroller = view.scrollDOM;
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stroke = ink.strokes.find(stroke => stroke.id === "ios-viewport-quality");
      const canvas = surface.canvas;
      const text = view.contentDOM;
      const position = element => {
        const {left, top} = element.getBoundingClientRect();
        return [left, top];
      };
      const difference = (a, b) => a.map((value, index) => value - b[index]);
      const startText = position(text), startInk = position(canvas);
      scroller.scrollLeft += 13;
      scroller.scrollTop += 17;
      // The bitmap must follow native scrolling before its contents are repainted.
      const immediate = { text: difference(position(text), startText), ink: difference(position(canvas), startInk) };
      await settle();
      const { x, y } = surface.toCanvasPoints(stroke)[1];
      const context = canvas.getContext("2d");
      const sample = (x, y) => {
        const pixel = new DOMPoint(x, y).matrixTransform(context.getTransform());
        return [...context.getImageData(Math.floor(pixel.x), Math.floor(pixel.y), 1, 1).data];
      };
      const rgba = sample(x, y);
      // Exercise the optional Modern Draw renderer's jitter and retrace handling.
      const settings = controller.settings;
      controller.updateSettings({...settings, excalidrawPencil: false});
      const pressureStroke = { ...stroke, id: "ios-retraced-pressure", width: 8,
        opacity: 0.5, color: "#00aa32", pressureSensitive: true,
        points: [[0, 55, 0.15], [25, 55, 0.9], [55, 55, 0.2], [25, 55, 0.65], [8, 72, 0.4]]
          .map(([x, y, pressure]) => ({ x: stroke.points[0].x + x, y, pressure })) };
      const retrace = [];
      for (const pressureSensitive of [true, false]) {
        const retraced = { ...pressureStroke, pressureSensitive };
        ink.append(retraced);
        await settle();
        const [first, , turn] = surface.toCanvasPoints(retraced);
        retrace.push(...Array.from({ length: 30 }, (_, i) => sample(first.x + (turn.x - first.x) * i / 29, first.y)));
        ink.eraseStrokes(new Set([retraced.id]));
      }
      const shaky = { ...stroke, id: "ios-shaky-pen", width: 2, color: "#ff9a00",
        points: Array.from({ length: 46 }, (_, index) => ({
          x: stroke.points[0].x + index * 1.5,
          y: 95 + (index % 2 ? 0.55 : -0.55),
          pressure: 0.5
        }))
      };
      ink.append(shaky);
      await settle();
      const path = surface.toCanvasPoints(shaky);
      const matrix = context.getTransform();
      const from = new DOMPoint(path[8].x, path[8].y - 8).matrixTransform(matrix);
      const to = new DOMPoint(path[37].x, path[8].y + 8).matrixTransform(matrix);
      const bitmap = context.getImageData(Math.ceil(from.x), Math.floor(from.y),
        Math.floor(to.x - from.x), Math.ceil(to.y - from.y));
      const midpoints = Array.from({ length: bitmap.width }, (_, x) => {
        let opacity = 0, moment = 0;
        for (let y = 0; y < bitmap.height; y++) {
          const index = (y * bitmap.width + x) * 4;
          const [red, green, blue, alpha] = bitmap.data.subarray(index, index + 4);
          if (red > 245 && green > 140 && green < 170 && blue < 10) {
            opacity += alpha;
            moment += y * alpha;
          }
        }
        return moment / opacity / matrix.d;
      });
      const wobble = Math.max(...midpoints) - Math.min(...midpoints);
      controller.updateSettings(settings);
      return { immediate, rgba, retrace, wobble };
    })()`) as { immediate: { text: number[]; ink: number[] }; rgba: number[]; retrace: number[][]; wobble: number };
    assert.ok(iosPan.immediate.text.every(delta => delta < -30), JSON.stringify(iosPan));
    assert.ok(iosPan.immediate.ink.every((delta, index) => Math.abs(delta - iosPan.immediate.text[index]) < 1), JSON.stringify(iosPan));
    assert.deepEqual(iosPan.rgba, [255, 0, 255, 255]);
    for (const [, green, , alpha] of iosPan.retrace) {
      assert.ok(green >= 168 && green <= 172 && Math.abs(alpha - 128) <= 1, JSON.stringify(iosPan.retrace));
    }
    assert.ok(iosPan.wobble < 0.3, `Expected under 0.3px of wobble at 250% zoom, got ${iosPan.wobble}`);
    const livePencil = await page.evaluate(`(async () => {
      const {view, notes, controller} = fixture;
      const ink = notes.get("Synced Note.md");
      const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
      const target = view.scrollDOM;
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      surface.setActiveTool("pen");
      await settle();
      const context = surface.canvas.getContext("2d");
      const viewport = target.getBoundingClientRect();
      const path = [[310, 290], [326, 290], [343, 297], [353, 312], [357, 329]];
      const readInk = () => {
        const matrix = context.getTransform();
        const start = new DOMPoint(299, 279).matrixTransform(matrix);
        const end = new DOMPoint(370, 342).matrixTransform(matrix);
        return context.getImageData(Math.floor(start.x), Math.floor(start.y),
          Math.ceil(end.x - start.x), Math.ceil(end.y - start.y)).data;
      };
      let pointerId = 110;
      const paint = (type, [x, y], pressure) => {
        target.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, isPrimary: true, button: 0,
          buttons: type === "pointerup" ? 0 : 1, pointerId, pointerType: "pen",
          clientX: viewport.left + x, clientY: viewport.top + y, pressure
        }));
      };
      const results = [];
      const settings = controller.settings;
      let comparisonChangedSavedInk = false;
      for (const [pressureEnabled, excalidrawPencil] of [[false, false], [true, false], [false, true]]) {
        controller.updateSettings({...controller.settings, stylusPressure: pressureEnabled, excalidrawPencil});
        await settle();
        const before = readInk();
        const count = ink.strokes.length;
        for (let index = 0; index < path.length; index++) {
          paint(index ? "pointermove" : "pointerdown", path[index], 0.2 + index * 0.15);
          await settle();
        }
        const preview = readInk();
        const active = Boolean(surface.activeStroke);
        paint("pointerup", path.at(-1), 0);
        await settle();
        const saved = readInk();
        results.push({
          active, count: ink.strokes.length - count,
          visibleWhileDrawing: preview.some((value, index) => value !== before[index]),
          samePixels: saved.every((value, index) => value === preview[index])
        });
        if (excalidrawPencil) {
          controller.updateSettings({...controller.settings, excalidrawPencil: false});
          await settle();
          comparisonChangedSavedInk = readInk().some((value, index) => value !== saved[index]);
        }
        ink.eraseStrokes(new Set([ink.strokes.at(-1).id]));
        await settle();
        pointerId++;
      }
      controller.updateSettings(settings);
      return { results, comparisonChangedSavedInk, enabledByDefault: settings.excalidrawPencil };
    })()`);
    assert.deepEqual(livePencil, {
      results: Array(3).fill({ active: true, count: 1, visibleWhileDrawing: true, samePixels: true }),
      comparisonChangedSavedInk: true,
      enabledByDefault: true
    });
    if (useWebKit) {
      const fractional = await page.evaluate(`(async () => {
        const {view, notes} = fixture;
        const ink = notes.get("Synced Note.md");
        const surface = view.plugins.find(plugin => plugin.value?.surface?.document === ink).value.surface;
        const scroller = view.scrollDOM;
        const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        view.dom.style.left = "0.13px";
        view.dom.style.top = "0.21px";
        surface.setZoom(1.37);
        scroller.scrollLeft += 5;
        scroller.scrollTop += 3;
        await settle();
        const viewport = scroller.getBoundingClientRect();
        const line = view.state.doc.line(2);
        const stroke = { id: "fractional-pixel-ink", tool: "pen", stylus: true, pressureSensitive: false,
          width: 2, color: "#ff00ff", opacity: 1, horizontalOrigin: surface.horizontalOriginWorld(),
          anchor: {pos: line.from, lineText: line.text}, points: [] };
        const {x, y, scale} = surface.strokeTransform(stroke);
        stroke.points = [[235,275],[286,297],[337,319]].map(([px,py]) => ({
          x:(px-x)/scale, y:(py-y)/scale, pressure:0.5
        }));
        ink.commit([stroke], false);
        await settle();
        const rect = surface.canvas.getBoundingClientRect();
        return {
          canvasX: rect.left,
          canvasY: rect.top,
          dpr: devicePixelRatio,
          pixelWidthRatio: surface.canvas.width / rect.width,
          rendering: getComputedStyle(surface.canvas).imageRendering,
          clip: {x: Math.floor(viewport.left + 276), y: Math.floor(viewport.top + 285), width: 20, height: 24}
        };
      })()`) as { canvasX: number; canvasY: number; dpr: number; pixelWidthRatio: number; rendering: string; clip: typeof clip };
      assert.equal(fractional.rendering, "pixelated");
      assert.ok(Math.abs(fractional.pixelWidthRatio - fractional.dpr) < 0.01, JSON.stringify(fractional));
      assert.ok([fractional.canvasX, fractional.canvasY].some(value =>
        Math.abs(value * fractional.dpr - Math.round(value * fractional.dpr)) > 0.1), JSON.stringify(fractional));
      const nativeEdge = await readInkEdge(fractional.clip, true);
      await page.locator(".modern-draw-overlay").evaluate(canvas => (canvas as HTMLCanvasElement).style.imageRendering = "auto");
      const filteredEdge = await readInkEdge(fractional.clip, true);
      assert.ok(nativeEdge.pureInk > 100 && nativeEdge.blended * 1.2 < filteredEdge.blended,
        JSON.stringify({ nativeEdge, filteredEdge, fractional }));
    }
  } finally {
    await browser.close();
  }
});
