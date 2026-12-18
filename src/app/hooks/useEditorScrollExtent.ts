import { useLayoutEffect, useRef, useState, type RefObject } from "react";

// Grow only above the chart. ChartEditorLayout sets the lower scroll limit at beat zero.
export function useEditorScrollExtent(viewport: RefObject<HTMLDivElement | null>, ready: HTMLDivElement | null) {
  const [topPadding, setTopPadding] = useState(0);
  const previousTop = useRef(0);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const grow = () => {
      const height = element.clientHeight;
      if (height && element.scrollTop < height) setTopPadding(top => top + height * 2);
    };
    const observer = new ResizeObserver(grow);
    observer.observe(element);
    element.addEventListener("scroll", grow);
    grow();
    return () => { observer.disconnect(); element.removeEventListener("scroll", grow); };
  }, [viewport, ready]);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop += topPadding - previousTop.current;
    previousTop.current = topPadding;
  }, [topPadding, viewport]);
  return topPadding;
}
