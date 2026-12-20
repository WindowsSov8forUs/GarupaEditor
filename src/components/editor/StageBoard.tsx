import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { GRID_KIND_COLOR, GRID_LINE_WIDTH } from "../../app/editorGridWindow";
import { DIFFICULTY_STYLE_MAP } from "../../difficultyStyle";
import { quantizeBeat } from "../../chartCore";
import type { StageEditor } from "../../app/hooks/useStageEditor";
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
  "--stage-line": `${GRID_LINE_WIDTH}px`,
  "--stage-divider": `var(--stage-line) solid ${GRID_KIND_COLOR.measure}`,
  "--stage-subdivider": `var(--stage-line) solid ${GRID_KIND_COLOR.beat}`,
  "--stage-light": DIFFICULTY_STYLE_MAP.EASY.fill,
  "--stage-section": DIFFICULTY_STYLE_MAP.HARD.fill,
} as CSSProperties;

const emptyScore: StageScore = [];

type Block = { column: number; beat: number; items: StageScore; mixed: boolean };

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
  const { columns, dimmed, expandedGroup } = editor;
  return <div className="stage-columns stage-header" data-expanded={expandedGroup ?? "none"} style={style}>
    {columns.map((slot, index) => {
      const dim = dimmed[index] || undefined;
      if (slot === "music") return <span key={slot} data-dim={dim}>乐段</span>;
      const characterIndex = (characterTracks as readonly string[]).indexOf(slot);
      const group = slot === "all" || characterIndex >= 0 ? "chara" : "psyllium";
      const expanded = expandedGroup === group;
      const first = !expanded || characterIndex === 0 || slot === "move";
      const last = !expanded || characterIndex === characterTracks.length - 1 || slot === "color";
      const label = group === "chara"
        ? (expanded ? `角色 ${characterIndex + 1}` : "角色动作")
        : (expanded ? (first ? "荧光棒动作" : "荧光棒颜色") : "荧光棒");
      return <button key={slot} type="button" data-input-only aria-expanded={expanded} data-sub={!first || undefined}
        data-dim={dim} onClick={() => editor.toggleExpanded(group)}>
        {first && <StageArrow right={expanded} />}
        <span>{label}</span>
        {last && <StageArrow right={!expanded} />}
      </button>;
    })}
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
  const { score = emptyScore, expandedGroup, selected, tool, clipboard, pasting, columns: names, dimmed, dragging, setDragging } = editor;
  const expanded = expandedGroup === "chara";
  const board = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [hover, setHover] = useState<{ column: number; beat: number }>();
  const [delta, setDelta] = useState(0);
  const [box, setBox] = useState<Box>();
  const press = useRef<Press | null>(null);
  const blocks = useMemo(() => projectBlocks(score, names), [score, names]);

  const actions = useMemo(() => tool && names.map(slot => stageToolActions(slot, tool)), [names, tool]);
  const hoverAction = hover && actions?.[hover.column]?.[0];
  const draggedBlocks = useMemo(() => dragging && projectBlocks(dragging, names), [dragging, names]);
  const clipboardBlocks = useMemo(() => pasting && clipboard.length ? projectBlocks(clipboard, names) : undefined, [pasting, clipboard, names]);
  const previewBlocks = dragging ? draggedBlocks : pasting ? clipboardBlocks : undefined;
  const previewDelta = dragging
    ? (dragging[0]!.beat + delta >= -1e-6 ? delta : undefined)
    : pasting && hover && clipboard.length ? hover.beat - clipboard[0]!.beat : undefined;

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
    setBox(undefined);
    editor.pointer.current = null;
    // Changing the expanded group or leaving the stage unmounts this board.
    return () => setDragging(null);
  }, [score, editor.pointer, tool, editor.pasting, setDragging]);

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
    setDragging(null);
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
    if (!p && (actions || (pasting && clipboard.length)) && event.pointerType === "mouse") {
      const cell = (event.target as Element).closest<HTMLElement>("[data-column]");
      const column = Number(cell?.dataset.column);
      const block = blocks[Number(cell?.dataset.block)];
      const target = block?.beat ?? beat;
      const blocked = pasting
        ? !cell
        : event.ctrlKey || event.metaKey || !actions?.[column]?.length || (names[column] === "all" && block?.mixed);
      if (event.buttons || blocked || target < 0 || target > axis.totalBeats) setHover(undefined);
      else if (hover?.column !== column || hover.beat !== target) setHover({ column, beat: target });
      return;
    }
    if (!p || p.pointer !== event.pointerId || !moved(p, event)) return;
    if (p.box) setBox(rectangle(p, event));
    else if (p.moving.length) {
      if (dragging !== p.moving) setDragging(p.moving);
      setDelta(beat - p.beat);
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
        return <button key={first.id} type="button" data-input-only aria-label={stageBlockLabel(block, expanded)} data-column={column} data-slot={names[column]} data-block={index}
          data-dim={dimmed[column] || undefined} data-action={mixed ? undefined : first.action} aria-pressed={items.some(n => selected.has(n.id))}
          className={"stage-chip" + (mixed ? " mixed" : "")} style={{ top: y, gridColumn: (column + 1) + " / span 1" }}>
          {blockContent(block, expanded)}
        </button>;
      })}
      {hover && hoverAction && <div className="stage-chip ghost" aria-hidden="true" data-slot={names[hover.column]} data-action={hoverAction.action}
        style={{ gridColumn: (hover.column + 1) + " / span 1", top: axis.beatToY(hover.beat) }}>
        {chipContent(hoverAction, expanded)}
      </div>}
      {previewDelta !== undefined && previewBlocks?.map(block => {
        const note = block.items[0]!;
        return <div key={note.id} className={"stage-chip ghost" + (block.mixed ? " mixed" : "")}
          aria-hidden="true" data-slot={names[block.column]} data-action={block.mixed ? undefined : note.action}
          style={{ gridColumn: (block.column + 1) + " / span 1", top: axis.beatToY(block.beat + previewDelta) }}>
          {blockContent(block, expanded)}
        </div>;
      })}
    </div>
  </div>;
}
