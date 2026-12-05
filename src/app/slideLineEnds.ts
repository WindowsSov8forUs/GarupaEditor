import {
  isDirectionalNoteType,
  normalizeDirectionalWidth,
  normalizeRhythmWidth,
  type ChartNote,
} from "../chartCore";

/** Where a Slide's line passes a node: the lane of its centre there and its width in lanes. */
export type SlideLineEnd = { beat: number; lane: number; width: number };

/**
 * A node as the line into it (`incoming`) or out of it (`outgoing`) sees it: the lane the line passes the note at
 * (a Directional's near or far member, any other note's centre) and the line's width there in lanes (a
 * Directional's member is one lane wide, a HABAHIRO note its own width, any other note one), as the board draws
 * the line (useEditorRenderModel).
 */
export function slideLineEndOf(note: Pick<ChartNote, "type" | "lane" | "beat" | "width">,
  mode: "incoming" | "outgoing", habahiro: boolean): SlideLineEnd {
  if (isDirectionalNoteType(note.type)) {
    const span = normalizeDirectionalWidth(note.width);
    const lane = mode === "incoming" ? note.lane
      : note.type === "directional_flick_right" ? note.lane + span - 1 : note.lane - span + 1;
    return { beat: note.beat, lane, width: 1 };
  }
  if (!habahiro) return { beat: note.beat, lane: note.lane, width: 1 };
  return { beat: note.beat, lane: note.lane, width: normalizeRhythmWidth(note.width) };
}

/**
 * The width of a Hidden node on the line between two ends, `ratio` of the way from the first to the second: the
 * line's width there, rounded to a note width (whole lanes, 1 to 7). The rule the Slide shapes place nodes by.
 */
export function hiddenWidthOnLine(from: SlideLineEnd, to: SlideLineEnd, ratio: number): number {
  return normalizeRhythmWidth(Math.round(from.width + (to.width - from.width) * ratio));
}
