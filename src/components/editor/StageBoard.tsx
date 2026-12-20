import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { GRID_KIND_COLOR, GRID_LINE_WIDTH } from "../../app/editorGridWindow";
import { DIFFICULTY_STYLE_MAP } from "../../difficultyStyle";
import { quantizeBeat } from "../../chartCore";
import type { StageEditor, StageGroup } from "../../app/hooks/useStageEditor";
import { paintStageCommands, stageToolActions, transferStageCommands, type StageScore } from "../../app/stageCommandEdits";
import { characterTracks, stageSlot, type StageAction } from "../../simulator/engine/data/stageCommand";
import { swatch } from "./StagePalette";
import { lightDisplayOrder, stageBlockLabel, stageLabels } from "./stageLabels";
import "./StageBoard.css";

export interface StageAxis {
  beatToY(beat: number): number;
  yToBeat(y: number): number;
  beatToTime(beat: number): number;
  beatDivision: number;
  totalBeats: number;
}
// Use the same blue and amber as the editor's difficulty badges.
const stageStyle = {
  "--stage-divider": `${GRID_LINE_WIDTH}px solid ${GRID_KIND_COLOR.measure}`,
  "--stage-subdivider": `${GRID_LINE_WIDTH}px solid ${GRID_KIND_COLOR.beat}`,
  "--stage-light": DIFFICULTY_STYLE_MAP.EASY.fill,
  "--stage-section": DIFFICULTY_STYLE_MAP.HARD.fill,
} as CSSProperties;

const emptyScore: StageScore = [];

type Block = { column: number; beat: number; items: StageScore; mixed: boolean };
const columns = (group: StageGroup | null) => [
  ...(group === "chara" ? characterTracks : ["all"]),
  ...(group === "psyllium" ? ["move", "color"] : ["psyllium"]),
  "music",
];

function projectBlocks(score: StageScore, names: readonly string[]): Block[] {
  const result: Block[] = [];
  const characters = new Map<number, StageScore[number][]>();
  const lights = new Map<number, StageScore[number][]>();
  for (const note of score) {
    const column = names.indexOf(stageSlot(note));
    if (column >= 0) {
      result.push({ column, beat: note.beat, items: [note], mixed: false });
      continue;
    }
    const group = note.track === "psyllium" ? lights : characters;
    const list = group.get(note.beat) ?? [];
    list.push(note);
    group.set(note.beat, list);
  }
  for (const [beat, items] of characters) {
    const mixed = items.length !== characterTracks.length || items.some(n => n.action !== items[0]!.action);
    result.push({ column: 0, beat, items, mixed });
  }
  for (const [beat, items] of lights) {
    result.push({ column: names.indexOf("psyllium"), beat, items, mixed: items.length > 1 });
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

function StageArrow({ right }: { right: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 10 14" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d={right ? "M2 1l6 6-6 6" : "M8 1L2 7l6 6"} />
  </svg>;
}

export function StageHeader({ editor, style }: { editor: StageEditor; style: CSSProperties }) {
  const { expandedGroup } = editor;
  const groupButtons = (group: StageGroup, title: string, labels: readonly string[]) => {
    const expanded = group === expandedGroup;
    return (expanded ? labels : [title]).map((label, index) =>
      <button key={label} type="button" data-input-only aria-expanded={expanded} data-sub={index > 0 || undefined}
        onClick={() => editor.toggleExpanded(group)}>
        {index === 0 && <StageArrow right={expanded} />}
        {label}
        {(!expanded || index === labels.length - 1) && <StageArrow right={!expanded} />}
      </button>);
  };
  return <div className="stage-columns stage-header" data-expanded={expandedGroup ?? "none"} style={style}>
    {groupButtons("chara", "角色动作", characterTracks.map((_, i) => `角色 ${i + 1}`))}
    {groupButtons("psyllium", "荧光棒", ["荧光棒动作", "荧光棒颜色"])}
    <span>乐段</span>
  </div>;
}

function chipContent(note: StageAction, expanded: boolean) {
  const label = stageLabels[note.action];
  const slot = stageSlot(note);
  if (slot === "color") return <><i style={{ background: swatch(note.action) }} /><span className="stage-long">{label}</span></>;
  if (slot === "music") return <>
    <span className="stage-long">{label}</span><span className="stage-short">{note.action === "sabi" ? "副歌" : "结束"}</span>
  </>;
  return expanded && slot.startsWith("chara") ? label.slice(0, 1) : label;
}

function blockContent(block: Block, expanded: boolean) {
  if (!block.mixed) return chipContent(block.items[0]!, expanded);
  if (block.items[0]!.track === "psyllium") return lightDisplayOrder(block.items).map(note =>
    <span key={note.id} className="stage-segment" data-action={note.action}>{chipContent(note, expanded)}</span>);
  return characterTracks.map(track => {
    const item = block.items.find(note => note.track === track);
    return <span key={track} className="stage-segment" data-action={item?.action}>
      {item && stageLabels[item.action].slice(0, 1)}
    </span>;
  });
}

function StageSections({ axis, score }: { axis: StageAxis; score: StageScore }) {
  const ranges = useMemo(() => sectionRanges(score, axis.totalBeats), [score, axis.totalBeats]);
  return <div className="stage-sections" aria-hidden="true">
    {ranges.map(([a, b]) => <i key={a} style={{ top: axis.beatToY(b), height: axis.beatToY(a) - axis.beatToY(b) }} />)}
  </div>;
}

type Box = { left: number; top: number; width: number; height: number };
type Press = { origin: number; box: boolean; pointer: number; x: number; y: number; beat: number; column: number; block?: Block; moving: StageScore };

export function StageBoard({ editor, axis, height, multi }: { editor: StageEditor; axis: StageAxis; height: number; multi: boolean }) {
  const { score = emptyScore, expandedGroup, selected, tool } = editor;
  const expanded = expandedGroup === "chara";
  const board = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [hover, setHover] = useState<{ column: number; beat: number }>();
  const [dragging, setDragging] = useState<{ group: StageScore; delta: number }>();
  const [box, setBox] = useState<Box>();
  const press = useRef<Press | null>(null);
  const names = useMemo(() => columns(expandedGroup), [expandedGroup]);
  const blocks = useMemo(() => projectBlocks(score, names), [score, names]);

  const actions = useMemo(() => tool && names.map(slot => stageToolActions(slot, tool)), [names, tool]);
  const hoverAction = hover && actions?.[hover.column]?.[0];
  const group = dragging?.group;
  const draggedBlocks = useMemo(() => group && projectBlocks(group, names), [group, names]);
  // An invalid destination hides the preview but keeps the source columns active.
  const dimmed = names.map((_, column) => draggedBlocks
    ? !draggedBlocks.some(block => block.column === column)
    : !!actions && !actions[column]!.length);
  const previewDelta = dragging && dragging.group[0]!.beat + dragging.delta >= -1e-6 ? dragging.delta : undefined;

  useLayoutEffect(() => {
    const root = board.current!, viewport = root.closest<HTMLDivElement>(".playfield-scroll")!;
    const update = () => {
      setHover(undefined);
      setView({ top: viewport.scrollTop, height: viewport.clientHeight });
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
    setHover(undefined);
    setDragging(undefined);
    setBox(undefined);
    editor.pointer.current = null;
  }, [score, editor.pointer, tool, editor.pasting]);

  const beatAt = (y: number) => quantizeBeat(axis.yToBeat(y - board.current!.getBoundingClientRect().top), axis.beatDivision);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) { cancel(); return; }
    if (event.button !== 0) return;
    const cell = (event.target as Element).closest<HTMLElement>("[data-column]");
    setHover(undefined);
    if (!cell || dimmed[Number(cell.dataset.column)]) return;
    const block = blocks[Number(cell.dataset.block)];
    // Match chart selection on a blank mouse drag. One-finger drags still scroll the viewport.
    const box = event.pointerType === "mouse" && !block && !tool && !editor.pasting;
    const moving = !tool && !editor.pasting && block ? block.items.some(n => selected.has(n.id)) ? editor.selection : block.items : [];
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { origin: board.current!.getBoundingClientRect().top, box, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      beat: beatAt(event.clientY), column: Number(cell.dataset.column), block, moving };
  };
  const cancel = () => {
    press.current = null;
    setDragging(undefined);
    setBox(undefined);
    setHover(undefined);
  };
  const rectangle = (p: Press, event: PointerEvent, rect = board.current!.getBoundingClientRect()) => {
    const ax = p.x - rect.left, bx = event.clientX - rect.left;
    const ay = p.y - p.origin, by = event.clientY - rect.top;
    return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  };
  const moved = (p: Press, e: PointerEvent) => Math.hypot(e.clientY - p.y, e.clientX - p.x) > 5;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    const beat = beatAt(event.clientY);
    editor.pointer.current = beat;
    if (!p && actions && event.pointerType === "mouse") {
      const cell = (event.target as Element).closest<HTMLElement>("[data-column]");
      const column = Number(cell?.dataset.column);
      const block = blocks[Number(cell?.dataset.block)];
      const target = block?.beat ?? beat;
      if (event.buttons || event.ctrlKey || event.metaKey || !actions[column]?.length || (names[column] === "all" && block?.mixed)
        || target < 0 || target > axis.totalBeats) setHover(undefined);
      else if (hover?.column !== column || hover.beat !== target) setHover({ column, beat: target });
      return;
    }
    if (!p || p.pointer !== event.pointerId || !moved(p, event)) return;
    if (p.box) setBox(rectangle(p, event));
    else if (p.moving.length) {
      const delta = beat - p.beat;
      setDragging({ group: p.moving, delta });
    }
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.pointer !== event.pointerId) return;
    cancel();
    const additive = event.ctrlKey || event.metaKey || multi;
    if (moved(p, event)) {
      if (p.box) {
        const root = event.currentTarget;
        const bounds = root.getBoundingClientRect();
        const area = rectangle(p, event, bounds);
        const left = bounds.left + area.left, right = left + area.width;
        const top = bounds.top + area.top, bottom = top + area.height;
        const hits = [];
        for (const chip of root.querySelectorAll<HTMLElement>("[data-block]")) {
          const rect = chip.getBoundingClientRect();
          if (left <= rect.right && rect.left <= right && top <= rect.bottom && rect.top <= bottom) {
            hits.push(...blocks[Number(chip.dataset.block)]!.items);
          }
        }
        editor.choose(hits, additive);
      } else if (p.moving.length) editor.edit(transferStageCommands(score, p.moving, beatAt(event.clientY) - p.beat, false));
      return;
    }
    if (editor.pasting) { editor.paste(p.block?.beat ?? p.beat); return; }
    if (!tool || (names[p.column] === "all" && p.block?.mixed) || event.ctrlKey || event.metaKey) {
      editor.choose(p.block?.items ?? [], additive);
      return;
    }
    const beat = p.block?.beat ?? p.beat;
    const placements = actions?.[p.column]?.map(action => ({ ...action, beat }));
    if (placements?.length) editor.edit(paintStageCommands(score, placements));
  };

  // Keep the marquee region mounted while scrolling so each crossed chip can be measured on release.
  const top = Math.min(view.top, box?.top ?? view.top) - view.height / 2;
  const bottom = Math.max(view.top + view.height, box ? box.top + box.height : 0) + view.height / 2;
  return <div className="stage-surface" ref={board} style={{ ...stageStyle, height }} onPointerDown={down} onPointerMove={move}
    onContextMenu={event => {
      event.preventDefault();
      if (event.button !== 2) return;
      const chip = (event.target as Element).closest<HTMLElement>("[data-block]");
      if (chip?.dataset.dim) return;
      cancel();
      editor.rightClick(chip ? blocks[Number(chip.dataset.block)]!.items : undefined);
    }}
    onPointerLeave={() => { editor.pointer.current = null; setHover(undefined); }} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    {box && <div className="selection-rect" style={box} />}
    <StageSections axis={axis} score={score} />
    <div className="stage-columns stage-lanes" data-expanded={expandedGroup ?? "none"}>
      {names.map((name, column) => <div className="stage-lane" key={name} data-column={column} data-slot={name}
        data-sub={(name === "color" || (column > 0 && name.startsWith("chara"))) || undefined} data-dim={dimmed[column] || undefined} />)}
      {blocks.map((block, index) => {
        const { items, column, beat, mixed } = block;
        const first = items[0]!;
        const y = axis.beatToY(beat);
        if (y < top || y > bottom) return null;
        return <button key={first.id} type="button" data-input-only aria-label={stageBlockLabel(block, expanded)} data-column={column} data-block={index}
          data-dim={dimmed[column] || undefined} data-action={mixed ? undefined : first.action} aria-pressed={items.some(n => selected.has(n.id))}
          className={"stage-chip" + (mixed ? " mixed" : "")} style={{ top: y, gridColumn: (column + 1) + " / span 1" }}>
          {blockContent(block, expanded)}
        </button>;
      })}
      {hover && hoverAction && <div className="stage-chip ghost" aria-hidden="true" data-action={hoverAction.action}
        style={{ gridColumn: (hover.column + 1) + " / span 1", top: axis.beatToY(hover.beat) }}>
        {chipContent(hoverAction, expanded)}
      </div>}
      {previewDelta !== undefined && draggedBlocks?.map(block => {
        const note = block.items[0]!;
        return <div key={note.id} className={"stage-chip ghost" + (block.mixed ? " mixed" : "")}
          aria-hidden="true" data-action={block.mixed ? undefined : note.action}
          style={{ gridColumn: (block.column + 1) + " / span 1", top: axis.beatToY(block.beat + previewDelta) }}>
          {blockContent(block, expanded)}
        </div>;
      })}
    </div>
  </div>;
}
