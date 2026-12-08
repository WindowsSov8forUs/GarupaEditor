import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useUiViewport, type UiProjection, type UiProjectionName } from "./useUiViewport";
import "./UiViewport.css";

/** A projection's CSS variables: the window's (pages) at the root, the editor workspace's on its element. */
export function uiProjectionVariables(view: UiProjection): Record<string, string> {
  return {
    "--ui-scale": String(view.scale),
    "--ui-logical-width": `${view.logicalWidth}px`,
    "--ui-logical-height": `${view.logicalHeight}px`,
    "--ui-safe-left": `${view.safeInsets.left}px`, "--ui-safe-right": `${view.safeInsets.right}px`,
    "--ui-safe-top": `${view.safeInsets.top}px`, "--ui-safe-bottom": `${view.safeInsets.bottom}px`,
    "--ui-safe-logical-width": `${(view.width - view.safeInsets.left - view.safeInsets.right) / view.scale}px`,
    "--ui-safe-logical-height": `${(view.height - view.safeInsets.top - view.safeInsets.bottom) / view.scale}px`,
  };
}

/** The variables of a projection for an element's style (React re-renders it with the viewport). */
export function useUiProjectionStyle(projection: UiProjectionName): CSSProperties {
  return uiProjectionVariables(useUiViewport(projection)) as CSSProperties;
}

/**
 * Window-level values also reach portals, bootstrap screens and separate window routes. The editor's own values are
 * there too (--ui-editor-*), for the shell that frames its workspace.
 */
export function UiViewportRoot({ children }: { children: ReactNode }) {
  const view = useUiViewport("page"), editor = useUiViewport("editor");
  useLayoutEffect(() => {
    const root = document.documentElement;
    const values = {
      ...uiProjectionVariables(view),
      "--ui-editor-scale": String(editor.scale),
      "--ui-editor-safe-left": `${editor.safeInsets.left}px`, "--ui-editor-safe-right": `${editor.safeInsets.right}px`,
      "--ui-editor-safe-top": `${editor.safeInsets.top}px`, "--ui-editor-safe-bottom": `${editor.safeInsets.bottom}px`,
    };
    for (const [key, value] of Object.entries(values)) root.style.setProperty(key, value);
    root.dataset.uiLayout = view.stacked ? "stacked" : "columns";
  }, [view, editor]);
  return children;
}

/** A page receives its actual allocated region in design units, with one projection. */
export function UiPageViewport({ children, fullWindow = false }: { children: ReactNode; fullWindow?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const { scale, width: windowWidth, height: windowHeight } = useUiViewport();
  const [size, setSize] = useState({ width: 0, height: 0, left: 0, top: 0 });
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setSize(previous => {
      const width = element.clientWidth, height = element.clientHeight;
      const bounds = element.getBoundingClientRect();
      // Page animation is a presentation offset, not part of the layout origin.
      // ResizeObserver may run while the page is entering (or being resized).
      const motionRoot = element.closest<HTMLElement>("[data-original-page-motion]");
      const transform = motionRoot ? getComputedStyle(motionRoot).transform : "none";
      const motion = transform === "none" ? null : new DOMMatrixReadOnly(transform);
      const left = bounds.left - (motion?.m41 ?? 0), top = bounds.top - (motion?.m42 ?? 0);
      return previous.width === width && previous.height === height && previous.left === left && previous.top === top
        ? previous : { width, height, left, top };
    });
    const observer = new ResizeObserver(measure);
    observer.observe(element); measure();
    return () => observer.disconnect();
  }, [scale, windowWidth, windowHeight]);
  return <div ref={host} className="ui-page-viewport">
    <div className="ui-page-design ui-design-scale" style={{
      ...(fullWindow ? { position: "absolute", left: -size.left / scale, top: -size.top / scale } : {}),
      width: (fullWindow ? windowWidth : size.width) / scale,
      height: (fullWindow ? windowHeight : size.height) / scale,
      "--ui-page-window-center-x": `${(windowWidth / 2 - (fullWindow ? 0 : size.left)) / scale}px`,
      "--ui-page-window-center-y": `${(windowHeight / 2 - (fullWindow ? 0 : size.top)) / scale}px`,
    } as CSSProperties}>
      {children}
    </div>
  </div>;
}

/** Source coordinates are centered for prefabs, top-left for ordinary authored scenes. */
export function UiAuthoredSurface({ width, height, centered = true, className = "", style, children }: {
  width: number; height: number; centered?: boolean; className?: string; style?: CSSProperties; children: ReactNode;
}) {
  const { scale } = useUiViewport();
  return <div className={`ui-authored-surface ${className}`} style={{ ...style, width: width * scale, height: height * scale }}>
    <UiScaleOrigin centered={centered}>{children}</UiScaleOrigin>
  </div>;
}

export function UiScaleOrigin({ children, centered = false }: { children: ReactNode; centered?: boolean }) {
  return <div className={`ui-scale-origin${centered ? " is-centered" : ""}`}>{children}</div>;
}

/**
 * Component fit inside an already projected design region, not another window projection. `overflowVisible` keeps
 * parts drawn past the fitted bounds (an original sprite reaching over a frame) instead of clipping them.
 */
export function UiFitSurface({ width, height, fillSlot = false, overflowVisible = false, children }: {
  width: number; height: number; fillSlot?: boolean; overflowVisible?: boolean; children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setAvailable(previous => {
      const width = element.clientWidth, height = element.clientHeight;
      return previous.width === width && previous.height === height ? previous : { width, height };
    });
    const observer = new ResizeObserver(measure);
    observer.observe(element); measure();
    return () => observer.disconnect();
  }, []);
  const scale = fillSlot ? Math.min(available.width / width, available.height / height) : Math.min(1, available.width / width);
  return <div ref={host} className={`ui-fit-surface${overflowVisible ? " is-overflow-visible" : ""}`} style={{ maxWidth: fillSlot ? undefined : width, height: fillSlot ? "100%" : height * scale }}>
    <div style={{ position: "absolute", left: fillSlot ? (available.width - width * scale) / 2 : 0,
      top: fillSlot ? (available.height - height * scale) / 2 : 0,
      transform: `scale(${scale})`, transformOrigin: "0 0" }}>{children}</div>
  </div>;
}
