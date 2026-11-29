import type { DrawingTool, InkPoint, ModernDrawSettings } from "./model";

export function isInkDrawingTool(tool: DrawingTool): boolean {
  return tool === "pen" || tool === "highlighter" || tool === "eraser";
}

export function drawingToolForPointer(tool: DrawingTool, event: PointerEvent, useEraserTip: boolean): DrawingTool {
  return useEraserTip && isInkDrawingTool(tool) && event.pointerType === "pen"
    && (event.button === 5 || (event.buttons & 32) !== 0) ? "eraser" : tool;
}

export interface PinchGesture {
  clientX: number;
  clientY: number;
  deltaX: number;
  deltaY: number;
  scale: number;
}

export function isPalmPointer(event: PointerEvent, viewport: HTMLElement, settings: ModernDrawSettings): boolean {
  return event.pointerType === "touch" && inPalmRest(event, viewport, settings);
}

function inPalmRest(
  contact: Pick<Touch, "clientX" | "clientY">, viewport: HTMLElement, settings: ModernDrawSettings
): boolean {
  if (settings.writingHand === "off") return false;
  const bounds = viewport.getBoundingClientRect();
  return contact.clientY >= bounds.bottom - bounds.height * settings.palmRestHeight / 100
    && contact.clientY <= bounds.bottom && contact.clientX >= bounds.left && contact.clientX <= bounds.right;
}

export function guardDrawingTouches(
  host: HTMLElement,
  viewport: HTMLElement,
  getSettings: () => ModernDrawSettings,
  hasInkGesture: () => boolean,
  isControl: (target: EventTarget | null) => boolean,
  onPinch?: (gesture: PinchGesture) => void,
  onPinchEnd?: () => void,
  blocksTouchStart?: (touch: Touch) => boolean,
  touchInteraction?: { canInterrupt: () => boolean; interrupt: () => void }
): () => void {
  const listeners = new AbortController();
  const blockedTouches = new Set<number>();
  // Participating contacts still qualify for another pinch, but can't start a native pan on their own.
  const navigationTouches = new Map<number, { suppressPan: boolean; detach?: AbortController }>();
  let pinch: { first: number; second: number; x: number; y: number; distance: number } | undefined;
  let zoomInput: "touch" | "gesture" | undefined;
  let nativeScale: number | undefined;

  const endMissingTouches = (event: TouchEvent): void => {
    const live = new Set(Array.from(event.touches, ({ identifier }) => identifier));
    for (const [id, contact] of navigationTouches) {
      if (live.has(id)) continue;
      contact.detach?.abort();
      navigationTouches.delete(id);
    }
    for (const id of blockedTouches) if (!live.has(id)) blockedTouches.delete(id);
    if (!pinch || live.has(pinch.first) && live.has(pinch.second)) return;
    pinch = undefined;
    if (zoomInput !== "gesture") {
      zoomInput = undefined;
      if (event.type !== "touchcancel") nativeScale = undefined;
      onPinchEnd?.();
    }
  };

  // WebKit can start scrolling even after a canceled pointerdown. Cancel the
  // corresponding touch events while leaving ordinary finger scrolling available.
  const guard = (event: TouchEvent): void => {
    if (onPinch) endMissingTouches(event);
    if (isControl(event.target)) return;
    const drawing = hasInkGesture();
    const canInterrupt = drawing && Boolean(touchInteraction?.canInterrupt());
    const starting = event.type === "touchstart";
    let block = drawing;
    for (let index = 0; index < event.changedTouches.length; index += 1) {
      const touch = event.changedTouches[index];
      if ((drawing && !canInterrupt) || (starting && (inPalmRest(touch, viewport, getSettings()) || blocksTouchStart?.(touch)))) {
        blockedTouches.add(touch.identifier);
      } else if (onPinch && starting) {
        const bounds = viewport.getBoundingClientRect();
        if (touch.clientX >= bounds.left && touch.clientX <= bounds.right
          && touch.clientY >= bounds.top && touch.clientY <= bounds.bottom) {
          trackNavigationTouch(touch);
        }
      }
      block ||= blockedTouches.has(touch.identifier) || navigationTouches.get(touch.identifier)?.suppressPan === true;
    }
    if (onPinch && (!drawing || canInterrupt) && navigationTouches.size >= 2) {
      const contacts = Array.from(event.touches).filter(({ identifier }) =>
        navigationTouches.has(identifier) && !blockedTouches.has(identifier));
      const previous = pinch;
      const first = contacts.find(touch => touch.identifier === previous?.first) ?? contacts[0];
      const second = contacts.find(touch => touch.identifier === previous?.second && touch !== first)
        ?? contacts.find(touch => touch !== first);
      if (first && second) {
        if (canInterrupt) touchInteraction?.interrupt();
        navigationTouches.get(first.identifier)!.suppressPan = true;
        navigationTouches.get(second.identifier)!.suppressPan = true;
        const x = (first.clientX + second.clientX) / 2;
        const y = (first.clientY + second.clientY) / 2;
        const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
        pinch = { first: first.identifier, second: second.identifier, x, y, distance };
        if (zoomInput !== "gesture" && !starting && previous?.first === pinch.first && previous.second === pinch.second
          && previous.distance > 0 && distance > 0
          && (distance !== previous.distance || x !== previous.x || y !== previous.y)) {
          zoomInput = "touch";
          onPinch({ clientX: x, clientY: y, deltaX: x - previous.x, deltaY: y - previous.y, scale: distance / previous.distance });
        }
        block = true;
      }
    }
    if (block) {
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const release = (event: TouchEvent): void => {
    if (onPinch) {
      endMissingTouches(event);
      return;
    }
    for (let index = 0; index < event.changedTouches.length; index += 1) {
      blockedTouches.delete(event.changedTouches[index].identifier);
    }
  };

  const trackNavigationTouch = (touch: Touch): void => {
    if (navigationTouches.has(touch.identifier)) return;
    const target = touch.target;
    const detach = target && target !== host ? new AbortController() : undefined;
    navigationTouches.set(touch.identifier, { suppressPan: false, detach });
    if (!detach) return;
    const fromDetachedLine = (handler: (event: TouchEvent) => void) => (event: Event) => {
      if (!event.composedPath().includes(host)) handler(event as TouchEvent);
    };
    // Layout zoom can virtualize the originating line. Events for a held
    // contact still go to that line and no longer bubble through the editor.
    const options = { capture: true, signal: detach.signal };
    target.addEventListener("touchmove", fromDetachedLine(guard), { ...options, passive: false });
    target.addEventListener("touchend", fromDetachedLine(release), options);
    target.addEventListener("touchcancel", fromDetachedLine(release), options);
  };

  const { signal } = listeners;
  host.addEventListener("touchstart", guard, { capture: true, passive: false, signal });
  host.addEventListener("touchmove", guard, { capture: true, passive: false, signal });
  host.addEventListener("touchend", release, { capture: true, passive: true, signal });
  host.addEventListener("touchcancel", release, { capture: true, passive: true, signal });
  if (onPinch) {
    // WebKit can deliver a native gesture even when the note receives no touchmove.
    const nativeGesture = (event: Event): void => {
      if (isControl(event.target)) return;
      event.preventDefault();
      if (event.type === "gestureend") {
        nativeScale = undefined;
        if (zoomInput === "gesture") {
          zoomInput = undefined;
          onPinchEnd?.();
        }
        return;
      }
      if (event.type === "gesturestart") {
        nativeScale = 1;
        if (zoomInput === "gesture") {
          zoomInput = undefined;
          onPinchEnd?.();
        }
        return;
      }
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (nativeScale === undefined || !Number.isFinite(scale) || scale <= 0 || scale === nativeScale) return;
      const delta = scale / nativeScale;
      nativeScale = scale;
      if (zoomInput === "touch" || blockedTouches.size) return;
      if (hasInkGesture()) {
        if (!touchInteraction?.canInterrupt()) return;
        touchInteraction.interrupt();
      }
      const bounds = viewport.getBoundingClientRect();
      zoomInput = "gesture";
      onPinch({
        clientX: Number.isFinite(clientX) ? clientX : (bounds.left + bounds.right) / 2,
        clientY: Number.isFinite(clientY) ? clientY : (bounds.top + bounds.bottom) / 2,
        deltaX: 0, deltaY: 0, scale: delta
      });
    };
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      viewport.addEventListener(type, nativeGesture, { capture: true, passive: false, signal });
    }
  }
  return () => {
    listeners.abort();
    for (const contact of navigationTouches.values()) contact.detach?.abort();
  };
}

export function blockPointer(event: PointerEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

export function pointerSamples(event: PointerEvent): PointerEvent[] {
  const samples = event.getCoalescedEvents?.();
  return samples?.length ? samples : [event];
}

export function appendStylusEnd(points: InkPoint[], point: InkPoint): void {
  const previous = points.at(-1);
  if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) > 0.15) {
    points.push({ ...point, pressure: previous.pressure });
  }
}

export function updatePalmRest(element: HTMLElement, settings: ModernDrawSettings): void {
  element.hidden = settings.writingHand === "off";
  element.style.height = `${settings.palmRestHeight}%`;
}
