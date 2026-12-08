import { createContext, useContext, useSyncExternalStore } from "react";
import { originalUiSafeInsets, originalUiViewportScale, type OriginalUiSafeInsets } from "../simulator/public/layout";

/**
 * Pages and dialogs follow StarUI's safe area (the original's full-safe rule included); the editor workspace keeps the
 * system safe area alone, so the editing area is laid out as before on a wide screen.
 */
export type UiProjectionName = "page" | "editor";

export interface UiProjection {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly safeInsets: OriginalUiSafeInsets;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly stacked: boolean;
}

function project(width: number, height: number, safeInsets: OriginalUiSafeInsets): UiProjection {
  const scale = originalUiViewportScale(width, height, safeInsets);
  return { width, height, scale, safeInsets, logicalWidth: width / scale, logicalHeight: height / scale,
    stacked: height > width };
}

function readViewport(): Record<UiProjectionName, UiProjection> {
  const width = window.innerWidth, height = window.innerHeight;
  const style = getComputedStyle(document.documentElement);
  const inset = (edge: string) => Number.parseFloat(style.getPropertyValue(`--original-safe-${edge}`)) || 0;
  const horizontal = Math.max(inset("left"), inset("right"));
  const vertical = Math.max(inset("top"), inset("bottom"));
  const system = { left: horizontal, right: horizontal, top: vertical, bottom: vertical };
  return { page: project(width, height, originalUiSafeInsets(width, height, system)), editor: project(width, height, system) };
}

const sameProjection = (a: UiProjection, b: UiProjection) => a.width === b.width && a.height === b.height
  && a.scale === b.scale && a.safeInsets.left === b.safeInsets.left && a.safeInsets.top === b.safeInsets.top;

let snapshot = readViewport();
const listeners = new Set<() => void>();
// A resize may report the size before the WebView settles (the Android soft keyboard closing): read it again shortly.
let settleTimer: ReturnType<typeof setTimeout> | undefined;
function resizedAndSettled() {
  resized();
  clearTimeout(settleTimer);
  settleTimer = setTimeout(resized, 250);
}
function resized() {
  const next = readViewport();
  if (sameProjection(snapshot.page, next.page) && sameProjection(snapshot.editor, next.editor)) return;
  snapshot = next;
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener("resize", resizedAndSettled);
    window.visualViewport?.addEventListener("resize", resizedAndSettled);
  }
  listeners.add(listener);
  resized();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener("resize", resizedAndSettled);
      window.visualViewport?.removeEventListener("resize", resizedAndSettled);
      clearTimeout(settleTimer);
    }
  };
}

const UiProjectionContext = createContext<UiProjectionName>("page");
/** The projection for a subtree; its element sets the matching CSS variables (uiProjectionVariables). */
export const UiProjectionProvider = UiProjectionContext.Provider;

/** One viewport projection for authored dialogs and editor controls; chart coordinates remain independent. */
export const getUiViewport = (projection: UiProjectionName = "page") => snapshot[projection];

/** The projection of the subtree (pages unless inside the editor workspace), or the one named. */
export function useUiViewport(projection?: UiProjectionName) {
  const contextual = useContext(UiProjectionContext);
  return useSyncExternalStore(subscribe, () => snapshot)[projection ?? contextual];
}

export function useOriginalUiScale(): number {
  return useUiViewport().scale;
}
