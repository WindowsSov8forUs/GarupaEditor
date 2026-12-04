import { axisAtMs, type TimingGroupDef } from "../chart";

/** Beat 0 is drawn this far above the board's bottom edge. The editor geometry places notes with the same offset. */
export const ZERO_BEAT_RENDER_OFFSET_PX = 4;
/** The device pixel ratio the editor's canvases render at, at most. */
export const MAX_RENDER_DPR = 2;
const MIN_PIXELS_PER_SECOND = 1e-6;

type DisplayAxisOptions = {
  enabled: boolean;
  totalDurationSec: number;
  pixelsPerSecond: number;
  previewTimeSec: number;
  mainGroup: TimingGroupDef | null | undefined;
  padding?: { top: number; bottom: number };
};

export type EditorDisplayAxis = {
  contentHeight: number;
  timeToY: (timeSec: number) => number;
  yToTime: (y: number) => number;
  viewportTimeAtY: (y: number) => number;
  distanceAtTime: (timeSec: number, group?: TimingGroupDef | null) => number;
  timeToGroupY: (timeSec: number, group?: TimingGroupDef | null) => number;
};

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function distanceAtMs(
  group: TimingGroupDef | null | undefined,
  elapsedMs: number,
  pixelsPerSecond: number,
): number {
  return axisAtMs(group, elapsedMs) * pixelsPerSecond / 1000;
}

export function createEditorDisplayAxis(options: DisplayAxisOptions): EditorDisplayAxis {
  const totalDurationSec = Math.max(0, finiteOrZero(options.totalDurationSec));
  const pixelsPerSecond = Math.max(MIN_PIXELS_PER_SECOND, finiteOrZero(options.pixelsPerSecond));
  const baseHeight = Math.max(1, totalDurationSec * pixelsPerSecond);
  const previewTimeSec = clamp(finiteOrZero(options.previewTimeSec), 0, totalDurationSec);
  const group = options.enabled ? options.mainGroup : null;
  const origin = baseHeight + (options.padding?.top ?? 0);
  const contentHeight = Math.max(1, Math.ceil(origin + (options.padding?.bottom ?? 0)));

  const distanceAtTime = (timeSec: number, targetGroup: TimingGroupDef | null | undefined = group): number => {
    if (!options.enabled) {
      return Math.max(0, finiteOrZero(timeSec)) * pixelsPerSecond;
    }
    return distanceAtMs(targetGroup, Math.max(0, finiteOrZero(timeSec)) * 1000, pixelsPerSecond);
  };

  const timeToY = (timeSec: number): number => (
    origin - finiteOrZero(timeSec) * pixelsPerSecond - 1
  );

  const yToTime = (y: number): number => {
    const rawSec = (origin - finiteOrZero(y) - 1) / pixelsPerSecond;
    const zeroBeatOffsetSec = ZERO_BEAT_RENDER_OFFSET_PX / pixelsPerSecond;
    return rawSec <= zeroBeatOffsetSec ? 0 : rawSec;
  };

  const timeToGroupY = (timeSec: number, targetGroup: TimingGroupDef | null | undefined = group): number => {
    if (!options.enabled) {
      return timeToY(timeSec);
    }
    const previewY = timeToY(previewTimeSec);
    return previewY - (distanceAtTime(timeSec, targetGroup) - distanceAtTime(previewTimeSec, targetGroup));
  };

  return {
    contentHeight,
    timeToY,
    yToTime,
    viewportTimeAtY: y => (origin - finiteOrZero(y) - 1) / pixelsPerSecond,
    distanceAtTime,
    timeToGroupY,
  };
}
