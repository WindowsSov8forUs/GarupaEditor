import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { DIFFICULTY_STYLE_MAP } from "../../difficultyStyle";
import { editorGridWindow, GRID_KIND_COLOR, GRID_LINE_WIDTH } from "../../app/editorGridWindow";
import { quantizeBeat, type ChartNote } from "../../chartCore";
import type { StageEditor } from "../../app/hooks/useStageEditor";
import { paintStageCommands, transferStageCommands, type StagePlacement, type StageScore } from "../../app/stageCommandEdits";
import { characterTracks, isStageAction, stageSlot } from "../../simulator/engine/data/stageCommand";
import { toggleTrack } from "./StageBatchDialog";
import { stageLabels, swatch } from "./StagePalette";
import "./StageBoard.css";

export interface StageAxis {
  beatToY(beat: number): number;
  yToBeat(y: number): number;
  beatToTime(beat: number): number;
  beatDivision: number;
  beatsPerMeasure: number;
  notes: ChartNote[];
  maxNoteBeat: number;
  totalBeats: number;
  totalSteps: number;
  verticalZoom: number;
}
// Use the editor's difficulty badges for blue, amber and green. Pink and teal come from App.css.
const stageColors = {
  "--stage-light": DIFFICULTY_STYLE_MAP.EASY.fill,
  "--stage-section": DIFFICULTY_STYLE_MAP.HARD.fill,
  "--stage-hold": DIFFICULTY_STYLE_MAP.NORMAL.fill,
} as CSSProperties;

const emptyScore: StageScore = [];

type Block = { column: number; beat: number; items: StageScore; mixed: boolean };
const columns = (expanded: boolean) => [...(expanded ? characterTracks : ["all"]), "color", "move", "music"];

function projectBlocks(score: StageScore, expanded: boolean): Block[] {
  const names = columns(expanded);
  const result: Block[] = [];
  const byBeat = new Map<number, StageScore[number][]>();
  for (const note of score) {
    const slot = stageSlot(note);
    if (!expanded && slot.startsWith("chara")) {
      const list = byBeat.get(note.beat) ?? [];
      list.push(note);
      byBeat.set(note.beat, list);
    } else result.push({ column: names.indexOf(slot), beat: note.beat, items: [note], mixed: false });
  }
  for (const [beat, items] of byBeat) {
    const mixed = items.length !== characterTracks.length || items.some(n => n.action !== items[0]!.action);
    result.push({ column: 0, beat, items, mixed });
  }
  return result;
}

export function sectionRanges(score: StageScore, endBeat: number) {
  const result: [number, number][] = [];
  let start: number | undefined;
  for (const note of score) {
    if (note.track !== "music") continue;
    if (note.action === "sabi") start ??= note.beat;
    else if (start !== undefined) {
      result.push([start, note.beat]);
      start = undefined;
    }
  }
  if (start !== undefined) result.push([start, endBeat]);
  return result;
}

export function StageHeader({ editor, top }: { editor: StageEditor; top: number }) {
  const { expanded } = editor;
  return <div className="stage-columns stage-header" data-expanded={expanded} style={{ top }}>
    <button type="button" data-input-only aria-expanded={expanded} onClick={() => editor.toggleExpanded()}
      style={{ gridColumn: expanded ? "span 5" : "1" }}>角色 1–5 {expanded ? "▴" : "▾"}</button>
    <span style={{ gridColumn: "span 2" }}>荧光棒</span>
    <span style={{ gridRow: "span 2" }}>乐段<br />（仅标记）</span>
    {expanded ? characterTracks.map((track, i) => <button type="button" data-input-only key={track} aria-pressed={editor.targets.includes(track)}
      onClick={() => editor.setTargets(toggleTrack(editor.targets, track))}>{i + 1}</button>) : <span>全员</span>}
    <span>颜色</span><span>动作</span>
    {editor.pasting && <div className="stage-paste">点击目标拍粘贴，再按一次「粘贴」取消</div>}
  </div>;
}

function StageGrid({ axis, score, top, bottom }: { axis: StageAxis; score: StageScore; top: number; bottom: number }) {
  const { beatToY, beatDivision, beatsPerMeasure } = axis;
  const ranges = useMemo(() => sectionRanges(score, axis.totalBeats), [score, axis.totalBeats]);
  const lines = editorGridWindow({ ...axis, top, bottom, fullScan: false });
  return <div className="stage-grid" aria-hidden="true">
    {ranges.map(([a, b]) => <i key={a} style={{ top: beatToY(b), height: beatToY(a) - beatToY(b) }} />)}
    {lines.map(({ y, kind, step }) => <div key={step} style={{ top: y, borderTopWidth: GRID_LINE_WIDTH, color: GRID_KIND_COLOR[kind] }}>
      {kind === "measure" && step >= 0 && <b>{step / beatDivision / beatsPerMeasure + 1}</b>}
    </div>)}
    {axis.notes.map(note => {
      const start = beatToY(note.beat), end = note.endBeat === undefined ? start : beatToY(note.endBeat);
      if (start < top || end > bottom) return null;
      return <span key={note.id} className={start !== end ? "hold" : note.type.includes("flick") ? "flick" : "tap"}
        style={{ top: end, height: Math.max(2, start - end) }} />;
    })}
  </div>;
}

type Box = { left: number; top: number; width: number; height: number };
type Press = { origin: number; box: boolean; pointer: number; x: number; y: number; beat: number; column: number; block?: Block; moving: StageScore };

export function StageBoard({ editor, axis, height }: { editor: StageEditor; axis: StageAxis; height: number }) {
  const { score = emptyScore, expanded, selected, tool } = editor;
  const board = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, bottom: 0 });
  const [preview, setPreview] = useState<{ delta: number; group: StageScore }>();
  const [box, setBox] = useState<Box>();
  const press = useRef<Press | null>(null);
  const names = columns(expanded);
  const blocks = useMemo(() => projectBlocks(score, expanded), [score, expanded]);

  useLayoutEffect(() => {
    const root = board.current!, viewport = root.parentElement!;
    const update = () => {
      const top = viewport.scrollTop, h = viewport.clientHeight;
      setView({ top: Math.max(0, top - h / 2), bottom: top + 1.5 * h });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    viewport.addEventListener("scroll", update);
    const stopScroll = (event: TouchEvent) => {
      if (event.touches.length === 1 && (press.current?.moving.length || press.current?.box)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    root.addEventListener("touchmove", stopScroll, { passive: false });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", update);
      root.removeEventListener("touchmove", stopScroll);
    };
  }, []);
  useLayoutEffect(() => {
    press.current = null;
    setPreview(undefined);
    setBox(undefined);
    editor.pointer.current = null;
  }, [score, editor.pointer, tool, editor.marquee, editor.pasting]);

  if (!editor.showBoard) return <div ref={board} className="stage-surface" style={{ height }} />;
  const beatAt = (y: number) => quantizeBeat(axis.yToBeat(y - board.current!.getBoundingClientRect().top), axis.beatDivision);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) { cancel(); return; }
    if (event.button !== 0) return;
    const cell = (event.target as Element).closest<HTMLElement>("[data-column]");
    if (!cell) return;
    const block = blocks[Number(cell.dataset.block)];
    const moving = !tool && !editor.marquee && !editor.pasting && block ? block.items.some(n => selected.has(n.id)) ? editor.selection : block.items : [];
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { origin: board.current!.getBoundingClientRect().top, box: editor.marquee, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      beat: beatAt(event.clientY), column: Number(cell.dataset.column), block, moving };
  };
  const cancel = () => { press.current = null; setPreview(undefined); setBox(undefined); };
  const rectangle = (p: Press, event: PointerEvent) => {
    const rect = board.current!.getBoundingClientRect();
    const ax = p.x - rect.left, bx = event.clientX - rect.left;
    const ay = p.y - p.origin, by = event.clientY - rect.top;
    return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  };
  const moved = (p: Press, e: PointerEvent) => Math.hypot(e.clientY - p.y, e.clientX - p.x) > 5;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    const beat = beatAt(event.clientY);
    editor.pointer.current = beat;
    if (!p || p.pointer !== event.pointerId || !moved(p, event)) return;
    if (p.box) setBox(rectangle(p, event));
    else if (p.moving.length) {
      const delta = beat - p.beat;
      setPreview(p.moving[0]!.beat + delta < -1e-6 ? undefined : { group: p.moving, delta });
    }
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.pointer !== event.pointerId) return;
    cancel();
    const additive = event.ctrlKey || event.metaKey || editor.multi;
    if (moved(p, event)) {
      if (p.box) {
        const area = rectangle(p, event);
        const lanes = board.current!.querySelectorAll<HTMLElement>("[data-slot]");
        const left = board.current!.getBoundingClientRect().left;
        const hits = Array.from(lanes, lane => {
          const bounds = lane.getBoundingClientRect();
          return bounds.right - left >= area.left && bounds.left - left <= area.left + area.width;
        });
        editor.choose(blocks.flatMap(block => {
          const y = axis.beatToY(block.beat);
          return hits[block.column] && y >= area.top && y <= area.top + area.height ? block.items : [];
        }), additive);
      } else if (p.moving.length) editor.edit(transferStageCommands(score, p.moving, beatAt(event.clientY) - p.beat, false));
      return;
    }
    if (editor.pasting) { editor.paste(p.block?.beat ?? p.beat); return; }
    if (!tool || p.block?.mixed || event.ctrlKey || event.metaKey) {
      editor.choose(p.block?.items ?? [], additive);
      return;
    }
    const slot = names[p.column]!;
    const targets = slot === "all" ? characterTracks : [slot === "color" || slot === "move" ? "psyllium" : slot];
    const placements: StagePlacement[] = [];
    for (const track of targets) {
      const choice = { track, action: tool };
      if (isStageAction(choice) && (slot === "all" || stageSlot(choice) === slot)) {
        placements.push({ ...choice, beat: p.block?.beat ?? p.beat });
      }
    }
    if (placements.length) editor.edit(paintStageCommands(score, placements));
  };

  return <div className="stage-surface" ref={board} style={{ ...stageColors, height }} onPointerDown={down} onPointerMove={move}
    onPointerLeave={() => { editor.pointer.current = null; }} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    {box && <div className="selection-rect" style={box} />}
    <div className="editor-track-zone-background stage-background" />
    <StageGrid axis={axis} score={score} {...view} />
    <div className="stage-columns stage-lanes" data-expanded={expanded}>
      {names.map((name, column) => <div className="stage-lane" key={name} data-column={column} data-slot={name} />)}
      {blocks.map((block, index) => {
        const { items, column, beat, mixed } = block;
        const first = items[0]!;
        const y = axis.beatToY(beat);
        if (y < view.top || y > view.bottom) return null;
        const slot = stageSlot(first);
        const label = mixed ? "动作不同" : stageLabels[first.action];
        const short = expanded && slot.startsWith("chara");
        return <button key={first.id} type="button" data-input-only aria-label={label + "，第 " + beat + " 拍"} data-column={column} data-block={index}
          data-action={first.action} aria-pressed={items.some(n => selected.has(n.id))}
          className={"stage-chip" + (mixed ? " mixed" : "")} style={{ top: y, gridColumn: (column + 1) + " / span 1" }}>
          {slot === "color" && <i style={{ background: swatch(first.action) }} />}{short ? label.slice(0, 1) : label}
          {mixed && <span>{characterTracks.map(track => <i key={track} data-action={items.find(n => n.track === track)?.action} />)}</span>}
        </button>;
      })}
      {preview && projectBlocks(preview.group, expanded).map(block => {
        const note = block.items[0]!;
        return <div key={note.id} className="stage-chip ghost" style={{ gridColumn: (block.column + 1) + " / span 1",
          top: axis.beatToY(block.beat + preview.delta) }}>{block.mixed ? "动作不同" : stageLabels[note.action]}</div>;
      })}
    </div>
  </div>;
}
