import { DIFFICULTY_STYLE_MAP } from "../../difficultyStyle";
import type { StageScore } from "../../app/stageCommandEdits";
import { TRACK_ZONE_WIDTH } from "../../app/hooks/useEditorViewportZoom";
import { GRID_KIND_COLOR } from "../../app/editorGridWindow";
import { sectionRanges, type StageAxis } from "./StageBoard";
import { editorSlideLineWidth } from "../../app/editorNoteMetrics";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { drawNoteVisual, drawConnectionSegment, resolveSegmentGeometry, type CanvasNoteVisual } from "../../app/hooks/useCanvasPlayfieldBackend";
import type { RenderConnectionSegment } from "../../app/hooks/useEditorRenderModel";
import type { EditorDisplayAxis } from "../../app/editorDisplayAxis";
import { projectCanvasRenderResourceRuntimeAssets, type SkinAssets } from "../../skinLoader";
import "./EditorMinimap.css";
import { minimapLaneVisible } from "../../app/editorMinimapGeometry";

/** The least height the viewport frame is pressed by, in px: a long chart's frame is drawn only a few px tall. */
const MIN_FRAME_HIT = 24;

export function EditorMinimap({ stage, notes, segments, duration, laneCount, axis, viewport, getImage, skinAssets,
  resourcesVersion, top, noteScale }: {
  stage?: { score: StageScore; axis: StageAxis };
  notes: CanvasNoteVisual[]; segments: RenderConnectionSegment[]; duration: number; laneCount: number;
  axis: EditorDisplayAxis; viewport: RefObject<HTMLDivElement | null>;
  getImage: (url: string | null | undefined) => HTMLImageElement | null;
  skinAssets: SkinAssets | null; resourcesVersion: number; top: number; noteScale: number;
}) {
  const host = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ offset: number; pointer: number } | null>(null);
  const [{ width, height }, setSize] = useState({ width: 1, height: 1 });
  const [view, setView] = useState({ top: 0, height: 0 });
  const laneWidth = Math.max(1, width - 4) / laneCount;
  // The overview covers exactly [0, duration], with no unscrollable padding below zero.
  const plotHeight = Math.max(1, height);
  const y = (time: number) => (1 - time / duration) * plotHeight;
  const skin = useMemo(() => skinAssets ? projectCanvasRenderResourceRuntimeAssets(skinAssets) : null, [skinAssets]);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize({ width, height });
    };
    const observer = new ResizeObserver(measure); observer.observe(element); measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const update = () => {
      const a = y(axis.viewportTimeAtY(element.scrollTop));
      const b = y(axis.viewportTimeAtY(element.scrollTop + element.clientHeight));
      const start = Math.max(0, Math.min(height, a)), end = Math.max(0, Math.min(height, b));
      setView({ top: start, height: Math.max(1, end - start) });
    };
    const observer = new ResizeObserver(update); observer.observe(element);
    element.addEventListener("scroll", update); update();
    return () => { observer.disconnect(); element.removeEventListener("scroll", update); };
  }, [axis, viewport, duration, height, plotHeight]);
  // The view model rebuilds the stage wrapper on each render. Only its drawing inputs invalidate the overview.
  const score = stage?.score, beatToTime = stage?.axis.beatToTime, endBeat = stage?.axis.totalBeats;
  useLayoutEffect(() => {
    const target = canvas.current, ctx = target?.getContext("2d");
    if (!target || !ctx) return;
    const dpr = Math.max(1, window.devicePixelRatio);
    target.width = Math.round(width * dpr); target.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(8, 25, 55, 0.65)"; ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "rgb(0, 166, 166)"; ctx.fillRect(0, 0, 2, height); ctx.fillRect(width - 2, 0, 2, height);
    ctx.save(); ctx.beginPath(); ctx.rect(2, 0, width - 4, height); ctx.clip();
    const noteAlpha = score ? 0.35 : 1;
    for (const segment of segments) {
      if (!minimapLaneVisible(segment.fromX, segment.spanLanes, laneCount) ||
          !minimapLaneVisible(segment.toX, segment.spanLanes, laneCount)) continue;
      const texture = getImage(segment.textureKind === "curveSlide" ? skin?.curveSlideLine : skin?.longLine);
      const geometry = resolveSegmentGeometry({ fromX: 2 + segment.fromX * laneWidth, fromY: y(segment.fromY),
        toX: 2 + segment.toX * laneWidth, toY: y(segment.toY) });
      if (texture && geometry) drawConnectionSegment(ctx,
        score ? { opacity: segment.opacity * noteAlpha, muted: segment.muted } : segment, geometry,
        editorSlideLineWidth(segment.fromSpanLanes, laneWidth, noteScale), editorSlideLineWidth(segment.toSpanLanes, laneWidth, noteScale), texture);
    }
    for (const note of notes) {
      if (note.y < 0 || note.y > duration || !minimapLaneVisible(note.x, note.spanLanes, laneCount)) continue;
      drawNoteVisual(ctx, { ...note, x: note.x * laneWidth, y: y(note.y) }, 2, laneWidth, noteScale, getImage, noteAlpha);
    }
    if (score && beatToTime && endBeat !== undefined) {
      const position = (beat: number) => y(beatToTime(beat));
      ctx.fillStyle = DIFFICULTY_STYLE_MAP.HARD.fill;
      ctx.globalAlpha = 0.4;
      for (const [start, end] of sectionRanges(score, endBeat)) {
        ctx.fillRect(0, position(end), width, position(start) - position(end));
      }
      const density = new Map<number, number>();
      for (const command of score) {
        const row = Math.floor(position(command.beat));
        density.set(row, (density.get(row) ?? 0) + 1);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = GRID_KIND_COLOR.measure;
      for (const [row, count] of density) ctx.fillRect(2, row, (width - 4) * Math.min(1, count / 7), 1);
    }
    ctx.restore();
  }, [score, beatToTime, endBeat, notes, segments, duration, laneCount, width, height, laneWidth, noteScale, skin, getImage, resourcesVersion, plotHeight]);
  const seek = (clientY: number) => {
    const element = viewport.current, rect = host.current?.getBoundingClientRect();
    if (!element || !rect) return;
    const local = clientY - rect.top - (drag.current?.offset ?? 0);
    // The frame's top stays on the overview: dragged past its top edge it holds at the chart's end.
    const time = Math.max(0, Math.min(duration, (1 - local / plotHeight) * duration));
    element.scrollTop = axis.timeToY(time);
  };
  // Half a standard lane. Share space with the flex:1 viewport directly so its rounded clientWidth
  // cannot feed back into the layout and make the track and header oscillate by a pixel.
  return <aside className="editor-minimap-column" style={{ flex: TRACK_ZONE_WIDTH / 7 / 2 }}>
    <div ref={host} className="editor-minimap" style={{ top }} aria-label={stage ? "指令谱缩略图" : "谱面缩略图"}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
        const element = viewport.current;
        const local = event.clientY - event.currentTarget.getBoundingClientRect().top;
        // The frame is pressed (dragged by the distance moved) within at least MIN_FRAME_HIT px around its middle,
        // however short it is drawn; elsewhere a press brings the frame's middle there first.
        const hitHalf = Math.max(view.height, MIN_FRAME_HIT) / 2, middle = view.top + view.height / 2;
        const onFrame = local >= middle - hitHalf && local <= middle + hitHalf;
        const actualTop = element ? y(axis.viewportTimeAtY(element.scrollTop)) : view.top;
        drag.current = { pointer: event.pointerId, offset: onFrame ? local - actualTop : view.height / 2 };
        seek(event.clientY);
      }}
      onPointerMove={event => { if (drag.current?.pointer === event.pointerId) seek(event.clientY); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <canvas ref={canvas} style={{ width, height }} aria-hidden="true" />
      <div className="editor-minimap-viewport" style={{ top: view.top, height: view.height }} />
    </div>
  </aside>;
}
