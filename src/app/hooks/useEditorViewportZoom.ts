import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MODIFIER_WHEEL_SURFACE_ATTRIBUTE } from "../modifierWheel";
import { EDITOR_VERTICAL_ZOOM_MAX, EDITOR_VERTICAL_ZOOM_MIN } from "../editorSettingsSnapshot";

const ZOOM_COMMIT_DEBOUNCE_MS = 300;

export type EditorZoom = { width: number; vertical: number };
/**
 * Total width of the track zone as a share of the editor width. Event lines span the zone, and the horizontal
 * zoom stops when the track fills it.
 */
export const TRACK_ZONE_WIDTH = 0.85;

/**
 * The track zone in the editor, in screen px: `width` of the track (which always fills the zone) and `shift`, how far
 * the zone's centre sits right of the editor's centre. The zone's left edge stays where a TRACK_ZONE_WIDTH zone
 * pushed against the right mask would put it (the space left of it holds the event bubbles); the zone is then
 * narrowed so that the lane art, `laneArtRatio` times the track width and centred on it, ends at the solid edge of
 * the right mask (`edgeInset` inside the editor's right edge). A mask wider than the side margin keeps it centred.
 */
export function trackZoneGeometry(viewportWidth: number, edgeInset: number, laneArtRatio: number): { width: number; shift: number } {
  const nominal = TRACK_ZONE_WIDTH * viewportWidth;
  const left = (viewportWidth - nominal) / 2 + Math.max(0, viewportWidth * (1 - TRACK_ZONE_WIDTH) / 2 - edgeInset);
  const width = Math.max(1, 2 * nominal / (1 + Math.max(1, laneArtRatio)));
  return { width, shift: left + width / 2 - viewportWidth / 2 };
}
export function scaleEditorZoom(value: EditorZoom, factor: number, axis: "x" | "y" | "both"): EditorZoom {
  const low = Math.max(axis === "y" ? 0 : 0.25 / value.width, axis === "x" ? 0 : EDITOR_VERTICAL_ZOOM_MIN / value.vertical);
  const high = Math.min(axis === "y" ? Infinity : TRACK_ZONE_WIDTH / value.width, axis === "x" ? Infinity : EDITOR_VERTICAL_ZOOM_MAX / value.vertical);
  const applied = Math.max(low, Math.min(high, factor));
  return { width: axis === "y" ? value.width : value.width * applied,
    vertical: axis === "x" ? value.vertical : value.vertical * applied };
}

export function useEditorViewportZoom(
  viewport: RefObject<HTMLDivElement | null>,
  ready: boolean,
  options?: { onVerticalZoomCommit?: (value: number) => void },
) {
  const [width, setWidth] = useState(0);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    viewport.current = node;
    setElement(node);
  }, [viewport]);
  // The track always fills the track zone; only the vertical axis zooms.
  const [zoom, setZoom] = useState<EditorZoom>({ width: TRACK_ZONE_WIDTH, vertical: 1 });
  const current = useRef(zoom); current.current = zoom;
  const onCommitRef = useRef(options?.onVerticalZoomCommit);
  onCommitRef.current = options?.onVerticalZoomCommit;
  const cancelPendingCommitRef = useRef<(() => void) | null>(null);
  const setVerticalZoom = useCallback((value: number) => {
    cancelPendingCommitRef.current?.();
    current.current = { width: current.current.width, vertical: value };
    setZoom(previous => previous.vertical === value ? previous : { width: previous.width, vertical: value });
  }, []);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => { setWidth(element.clientWidth); element.scrollLeft = 0; };
    const observer = new ResizeObserver(measure); observer.observe(element); measure();
    // Every wheel event compounds into `pending` at once; React sees at most one zoom update per frame.
    let frame = 0;
    let pending: EditorZoom | null = null;
    let commitTimer = 0;
    let dirtyForCommit = false;
    let latestVertical = current.current.vertical;
    let activePinch = false;
    const clearCommit = () => {
      if (commitTimer) { window.clearTimeout(commitTimer); commitTimer = 0; }
      dirtyForCommit = false;
    };
    cancelPendingCommitRef.current = clearCommit;
    const flushCommit = () => {
      if (commitTimer) { window.clearTimeout(commitTimer); commitTimer = 0; }
      if (!dirtyForCommit) return;
      dirtyForCommit = false;
      onCommitRef.current?.(latestVertical);
    };
    const scheduleCommit = () => {
      dirtyForCommit = true;
      if (activePinch) return;
      if (commitTimer) window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(flushCommit, ZOOM_COMMIT_DEBOUNCE_MS);
    };
    const apply = (factor: number, requested: "x" | "y" | "both") => {
      // Horizontal zoom is fixed at the track zone: a horizontal gesture does nothing, a combined one zooms vertically.
      if (requested === "x") return;
      const axis = "y";
      const previous = pending ?? current.current, next = scaleEditorZoom(previous, factor, axis);
      if (next.width === previous.width && next.vertical === previous.vertical) return;
      pending = next;
      latestVertical = next.vertical;
      scheduleCommit();
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        const latest = pending;
        pending = null;
        if (latest) { current.current = latest; setZoom(latest); }
      });
    };
    // Ctrl + wheel and Shift + wheel zoom the vertical axis; Alt + wheel (horizontal) is consumed and ignored.
    const wheel = (event: WheelEvent) => {
      const axis = event.ctrlKey ? "both" : event.shiftKey ? "y" : event.altKey ? "x" : null;
      if (axis === null) return;
      event.preventDefault(); event.stopPropagation();
      // Some hosts move a Shift + wheel delta to the horizontal axis.
      const raw = event.deltaY || event.deltaX;
      const delta = raw * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
      apply(Math.exp(-delta * 0.002), axis);
    };
    element.setAttribute(MODIFIER_WHEEL_SURFACE_ATTRIBUTE, "");
    let singleY: number | null = null;
    let pinch: { x: number; y: number; distance: number; axis: "x" | "y" | "both" } | null = null;
    let pinched = false;
    const pair = (touches: TouchList) => {
      const a = touches[0]!, b = touches[1]!;
      return { x: Math.abs(a.clientX - b.clientX), y: Math.abs(a.clientY - b.clientY),
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
    };
    const start = (event: TouchEvent) => {
      if (event.touches.length < 2) { singleY = event.touches[0]?.clientY ?? null; return; }
      event.preventDefault(); pinched = true; singleY = null;
      activePinch = true;
      if (commitTimer) { window.clearTimeout(commitTimer); commitTimer = 0; }
      const p = pair(event.touches);
      pinch = { ...p, axis: p.x > p.y * 2 ? "x" : p.y > p.x * 2 ? "y" : "both" };
    };
    const move = (event: TouchEvent) => {
      event.preventDefault();
      if (pinch && event.touches.length >= 2) {
        const p = pair(event.touches), before = pinch.axis === "x" ? pinch.x : pinch.axis === "y" ? pinch.y : pinch.distance;
        const after = pinch.axis === "x" ? p.x : pinch.axis === "y" ? p.y : p.distance;
        if (before > 0 && after > 0) apply(after / before, pinch.axis);
        pinch = { ...p, axis: pinch.axis };
      } else if (!pinched && singleY !== null && event.touches[0]) {
        element.scrollTop += singleY - event.touches[0].clientY; singleY = event.touches[0].clientY;
      }
    };
    const end = (event: TouchEvent) => {
      if (pinched) event.preventDefault();
      if (event.touches.length < 2) {
        pinch = null;
        if (activePinch) { activePinch = false; flushCommit(); }
      }
      if (!event.touches.length) { pinched = false; singleY = null; }
    };
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("touchstart", start, { passive: false });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", end, { passive: false });
    element.addEventListener("touchcancel", end, { passive: false });
    return () => { if (frame) cancelAnimationFrame(frame); flushCommit(); if (cancelPendingCommitRef.current === clearCommit) cancelPendingCommitRef.current = null; observer.disconnect(); element.removeEventListener("wheel", wheel); element.removeAttribute(MODIFIER_WHEEL_SURFACE_ATTRIBUTE);
      element.removeEventListener("touchstart", start); element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end); element.removeEventListener("touchcancel", end); };
  }, [element, ready]);
  return { trackWidth: width * zoom.width, verticalZoom: zoom.vertical, setVerticalZoom, viewportWidth: width, attachViewport, viewportElement: element };
}
