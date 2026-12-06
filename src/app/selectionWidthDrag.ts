import {
  approxEq,
  isDirectionalNoteType,
  isRhythmWidthEditableType,
  limitDirectionalWidening,
  noteLaneBounds,
  type ChartNote,
} from "../chartCore";
import { hiddenWidthOnLine, slideLineEndOf, type SlideLineEnd } from "./slideLineEnds";

/** The selection frame edge being dragged; its lane delta moves that edge (positive: to the right). */
export type SelectionWidthEdge = "left" | "right";

type SlideChainLike = { id?: string; noteIds: string[]; long?: true };

export type SelectionWidthContext = {
  notes: readonly ChartNote[];
  selectedNoteIds: readonly string[];
  slideChains: readonly SlideChainLike[];
  habahiro: boolean;
  /** Directionals widen without limit (HABAHIRO or ExGarupa); otherwise up to DIRECTIONAL_WIDTH_LIMIT. */
  directionalUnlimited: boolean;
  laneMin: number;
  laneMax: number;
};

/** HABAHIRO caps a rhythm note's width; a Directional is capped only outside HABAHIRO and ExGarupa (directionalUnlimited). */
const RHYTHM_WIDTH_MAX = 7;

/** The note with its lane span set to [start, end]: a Directional is anchored at its root end, any other note at its
 * centre. */
function withBounds(note: ChartNote, start: number, end: number): ChartNote {
  const width = end - start + 1;
  const lane = note.type === "directional_flick_left" ? end : note.type === "directional_flick_right" ? start
    : (start + end) / 2;
  return { ...note, lane, width };
}

/**
 * Whether the selection can be resized from the frame: every selected note is a Directional, or (HABAHIRO only)
 * a rhythm note whose width is editable. Outside HABAHIRO one non-Directional note hides the handles.
 */
export function canResizeSelectionWidth({ notes, selectedNoteIds, habahiro }: SelectionWidthContext): boolean {
  if (selectedNoteIds.length === 0) return false;
  const selected = new Set(selectedNoteIds);
  let any = false;
  for (const note of notes) {
    if (!selected.has(note.id)) continue;
    any = true;
    if (isDirectionalNoteType(note.type)) continue;
    if (!habahiro || note.type === "hidden" || !isRhythmWidthEditableType(note.type)) return false;
  }
  return any;
}

/**
 * HABAHIRO: the Hidden nodes that go with the resized visible nodes of their Slide, placed on the resized line.
 * They are the ones the mirror tools take along: those between two selected visible nodes, before a selected first
 * visible node and after a selected last one. Each keeps where it sat across the straight line between the visible
 * nodes beside it (a curve keeps its shape) and takes the line's new width there. Null when one would leave the
 * board further than it already did.
 */
function hiddenNodesOnResizedLines(context: SelectionWidthContext, selected: ReadonlySet<string>,
  byId: ReadonlyMap<string, ChartNote>, changed: ReadonlyMap<string, ChartNote>): ChartNote[] | null {
  const { slideChains, laneMin, laneMax } = context;
  const result: ChartNote[] = [];
  const ratioAt = (from: SlideLineEnd, to: SlideLineEnd, beat: number) =>
    Math.abs(to.beat - from.beat) <= 1e-9 ? 0 : Math.max(0, Math.min(1, (beat - from.beat) / (to.beat - from.beat)));
  // `before` and `after` are the visible nodes on either side (one is absent past the Slide's first or last).
  const place = (hidden: ChartNote, before: ChartNote | null, after: ChartNote | null): boolean => {
    const ends = (resized: boolean) => {
      const of = (note: ChartNote, mode: "incoming" | "outgoing") =>
        slideLineEndOf(resized ? changed.get(note.id) ?? note : note, mode, true);
      const from = before ? of(before, "outgoing") : of(after!, "incoming");
      const to = after ? of(after, "incoming") : from;
      return { from, to };
    };
    const old = ends(false), next = ends(true);
    const ratio = ratioAt(old.from, old.to, hidden.beat);
    const centreOn = (line: { from: SlideLineEnd; to: SlideLineEnd }) => line.from.lane + (line.to.lane - line.from.lane) * ratio;
    const width = hiddenWidthOnLine(next.from, next.to, ratio);
    const lane = Number((centreOn(next) + (hidden.lane - centreOn(old))).toFixed(6));
    const placed: ChartNote = { ...hidden, lane, width };
    if (placed.lane === hidden.lane && placed.width === hidden.width) return true;
    const was = noteLaneBounds(hidden, true), now = noteLaneBounds(placed, true);
    if (now.start < Math.min(laneMin, was.start) - 1e-6 || now.end > Math.max(laneMax, was.end) + 1e-6) return false;
    result.push(placed);
    return true;
  };
  for (const chain of slideChains) {
    if (chain.long === true) continue;
    const nodes = chain.noteIds.map(id => byId.get(id)).filter((note): note is ChartNote => !!note);
    const visible = nodes.flatMap((note, index) => note.type === "hidden" ? [] : [index]);
    if (visible.length === 0) continue;
    const take = (from: number, to: number, before: ChartNote | null, after: ChartNote | null): boolean => {
      for (let index = from; index < to; index += 1) {
        const node = nodes[index]!;
        if (node.type === "hidden" && !selected.has(node.id) && !changed.has(node.id) && !place(node, before, after)) return false;
      }
      return true;
    };
    const first = visible[0]!, last = visible[visible.length - 1]!;
    if (selected.has(nodes[first]!.id) && !take(0, first, null, nodes[first]!)) return null;
    if (selected.has(nodes[last]!.id) && !take(last + 1, nodes.length, nodes[last]!, null)) return null;
    for (let pair = 0; pair + 1 < visible.length; pair += 1) {
      const left = nodes[visible[pair]!]!, right = nodes[visible[pair + 1]!]!;
      if (selected.has(left.id) && selected.has(right.id) && !take(visible[pair]! + 1, visible[pair + 1]!, left, right)) return null;
    }
  }
  return result;
}

/**
 * The notes after moving one edge of every selected note by `delta` lanes, or null when that change is not
 * allowed for all of them: one note that cannot take it (width below 1, a HABAHIRO rhythm width above 7, a lane
 * outside the board, an overlap at its beat) stops the whole change.
 *
 * In HABAHIRO a Slide's Hidden nodes beside the resized visible nodes follow the line (hiddenNodesOnResizedLines).
 *
 * A Long keeps its shape: a non-Directional endpoint takes its partner along (a non-Directional partner takes the
 * same lanes; a Directional tail moves to the head's new centre lane), and a Directional tail may only change
 * width without moving its lane.
 */
export function planSelectionWidthChange(context: SelectionWidthContext, edge: SelectionWidthEdge,
  delta: number): ChartNote[] | null {
  const { notes, selectedNoteIds, slideChains, habahiro, laneMin, laneMax } = context;
  if (delta === 0 || !canResizeSelectionWidth(context)) return null;
  const selected = new Set(selectedNoteIds);
  const byId = new Map(notes.map(note => [note.id, note] as const));
  const longChainByNoteId = new Map<string, SlideChainLike>();
  for (const chain of slideChains) {
    if (chain.long === true) for (const id of chain.noteIds) longChainByNoteId.set(id, chain);
  }

  const changed = new Map<string, ChartNote>();
  for (const id of selectedNoteIds) {
    const note = byId.get(id);
    if (!note) continue;
    const bounds = noteLaneBounds(note, habahiro);
    const start = edge === "left" ? bounds.start + delta : bounds.start;
    const end = edge === "right" ? bounds.end + delta : bounds.end;
    if (end < start) return null;
    const directional = isDirectionalNoteType(note.type);
    if (!directional && end - start + 1 > RHYTHM_WIDTH_MAX) return null;
    if (directional && limitDirectionalWidening(bounds.end - bounds.start + 1, end - start + 1,
      context.directionalUnlimited) !== end - start + 1) return null;
    const next = withBounds(note, start, end);
    const chain = longChainByNoteId.get(id);
    if (chain) {
      const partnerId = chain.noteIds.find(other => other !== id);
      const partner = partnerId === undefined ? undefined : byId.get(partnerId);
      if (directional) {
        // A Directional Long tail sits on the head's centre lane; only its width may change.
        if (!approxEq(next.lane, note.lane)) return null;
      } else if (partner && !selected.has(partner.id)) {
        changed.set(partner.id, isDirectionalNoteType(partner.type)
          // The root the original keeps, ⌊(first + last) / 2⌋ counted from the span's first lane.
          ? { ...partner, lane: Number((start + Math.floor((end - start) / 2)).toFixed(6)) }
          : withBounds(partner, start, end));
      }
    }
    changed.set(id, next);
  }
  if (changed.size === 0) return null;
  if (habahiro) {
    const followers = hiddenNodesOnResizedLines(context, selected, byId, changed);
    if (followers === null) return null;
    for (const hidden of followers) changed.set(hidden.id, hidden);
  }

  const next = notes.map(note => changed.get(note.id) ?? note);

  // Every note whose lanes changed must stay on the board and clear every other note at its beat.
  const moved = next.filter((note, index) => note !== notes[index]);
  const movedIds = new Set(moved.map(note => note.id));
  for (const note of moved) {
    if (note.type === "hidden") continue;
    const bounds = noteLaneBounds(note, habahiro);
    if (bounds.start < laneMin - 1e-6 || bounds.end > laneMax + 1e-6) return null;
    for (const other of next) {
      if (other.id === note.id || other.type === "hidden" || !approxEq(other.beat, note.beat)) continue;
      // A pair of moved notes is checked once.
      if (movedIds.has(other.id) && other.id < note.id) continue;
      const otherBounds = noteLaneBounds(other, habahiro);
      if (bounds.start <= otherBounds.end && otherBounds.start <= bounds.end) return null;
    }
  }
  return next;
}

/**
 * The delta the drag actually applies: walking from 0 toward `raw`, the last step the whole selection can take
 * (the frame stops before the first width that is not allowed, so it never jumps past a blocking note).
 */
export function allowedSelectionWidthDelta(context: SelectionWidthContext, edge: SelectionWidthEdge,
  raw: number): number {
  const step = raw > 0 ? 1 : -1;
  let allowed = 0;
  for (let delta = step; Math.abs(delta) <= Math.abs(raw); delta += step) {
    if (!planSelectionWidthChange(context, edge, delta)) break;
    allowed = delta;
  }
  return allowed;
}
