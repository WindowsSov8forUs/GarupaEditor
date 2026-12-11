import {
  GLOBAL_TIMING_GROUP_ID,
  normalizeNoteTimingGroup,
  normalizeTimingGroup,
  noteLaneSpanStart,
  type ChartNote,
  type ChartSettings,
  type ChartSvEvent,
  type ChartTimingGroupMap,
  type EditorOptionSettings,
  isDirectionalNoteType,
} from "../chartCore";
import type { SlideChain } from "./editorHelpers";

export type ChartStateLike = {
  notes: ChartNote[];
  slideChains: SlideChain[];
  svEvents?: ChartSvEvent[];
  timingGroups?: ChartTimingGroupMap;
};

export type SlideNodeRole = "head" | "middle" | "tail";

function normalizeNoteWidth(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
}

function degradeDirectionalToFlick(note: ChartNote): ChartNote {
  if (!isDirectionalNoteType(note.type)) {
    return {
      ...note,
      width: normalizeNoteWidth(note.width),
    };
  }
  return {
    ...note,
    type: "flick",
    width: 1,
  };
}

type ModeOptionInput = Pick<EditorOptionSettings, "spRhythmNoteEnabled" | "exGarupaEnabled">;

export function canUseSpRhythm(options: Pick<ModeOptionInput, "spRhythmNoteEnabled">): boolean {
  return options.spRhythmNoteEnabled === true;
}

/** HABAHIRO is a chart header, not an application option. */
export function canUseHabahiro(settings: Pick<ChartSettings, "habahiro">): boolean {
  return settings.habahiro === true;
}

export function canUseExGarupa(options: Pick<ModeOptionInput, "exGarupaEnabled">): boolean {
  return options.exGarupaEnabled === true;
}

export function canUseSv(options: Pick<ModeOptionInput, "exGarupaEnabled">): boolean {
  return canUseExGarupa(options);
}

export function normalizeSlideNodeForMode(
  note: ChartNote,
  role: SlideNodeRole,
  exGarupaEnabled: boolean,
): ChartNote {
  if (exGarupaEnabled) {
    return note;
  }

  if (role === "head" && (note.type === "flick" || isDirectionalNoteType(note.type))) {
    return {
      ...note,
      type: "single",
      width: normalizeNoteWidth(note.width),
      timingGroup: undefined,
    };
  }

  if (role === "middle" && note.type !== "single" && note.type !== "hidden") {
    return {
      ...note,
      type: "single",
      width: normalizeNoteWidth(note.width),
      timingGroup: undefined,
    };
  }

  return {
    ...note,
    timingGroup: undefined,
  };
}

/** SP features: directional flicks and hidden slide nodes. */
export function isChartUsingSpRhythm(input: ChartStateLike): boolean {
  return input.notes.some(
    (note) => isDirectionalNoteType(note.type) || note.type === "hidden",
  );
}

function noteUsesNonGlobalTimingGroup(note: ChartNote): boolean {
  return normalizeTimingGroup(note.timingGroup, GLOBAL_TIMING_GROUP_ID) !== GLOBAL_TIMING_GROUP_ID;
}

function chainUsesNonGlobalTimingGroup(chain: SlideChain): boolean {
  return normalizeTimingGroup(chain.timingGroup, GLOBAL_TIMING_GROUP_ID) !== GLOBAL_TIMING_GROUP_ID;
}

function eventUsesNonGlobalTimingGroup(event: ChartSvEvent): boolean {
  return normalizeTimingGroup(event.timingGroup, GLOBAL_TIMING_GROUP_ID) !== GLOBAL_TIMING_GROUP_ID;
}

function slideChainUsesExGarupa(chain: SlideChain, noteById: Map<string, ChartNote>): boolean {
  const notes = chain.noteIds
    .map((id) => noteById.get(id))
    .filter((note): note is ChartNote => note !== undefined);
  if (notes.length === 0) {
    return false;
  }
  const firstVisibleIndex = notes.findIndex((note) => note.type !== "hidden");
  if (firstVisibleIndex < 0) {
    return true;
  }
  const lastVisibleIndex = notes.map((note) => note.type !== "hidden").lastIndexOf(true);
  if (firstVisibleIndex > 0 || lastVisibleIndex < notes.length - 1) {
    return true;
  }
  const head = notes[firstVisibleIndex];
  if (head && (head.type === "flick" || isDirectionalNoteType(head.type))) {
    return true;
  }
  const middleNotes = notes.slice(firstVisibleIndex + 1, lastVisibleIndex);
  return middleNotes.some((note) => note.type !== "single" && note.type !== "hidden");
}

/** Standard charts have lanes 0–6; extended lane counts (ExGarupa) add lanes on both sides. */
const STANDARD_LANE_MIN = 0;
const STANDARD_LANE_MAX = 6;

/**
 * Lanes a note's width covers. Without HABAHIRO only a Directional is wide: the editor reads any other note as one lane
 * and ignores a width it still carries.
 */
function noteSpanWidth(note: ChartNote, habahiro: boolean): number {
  return habahiro || isDirectionalNoteType(note.type) ? normalizeNoteWidth(note.width) : 1;
}

/** Lanes a note covers: a Directional from its root toward its arrow, any other note centred on its lane. */
function noteLaneSpan(note: ChartNote, habahiro: boolean, width = noteSpanWidth(note, habahiro)): [number, number] {
  const start = noteLaneSpanStart(note.type, note.lane, width);
  return [start, start + width - 1];
}

function noteOutsideStandardLanes(note: ChartNote, habahiro: boolean): boolean {
  const [low, high] = noteLaneSpan(note, habahiro);
  return low < STANDARD_LANE_MIN - 1e-6 || high > STANDARD_LANE_MAX + 1e-6;
}

/** Moves a note that reaches outside lanes 0–6 back inside, keeping its width (at most 7 lanes). */
function clampNoteToStandardLanes(note: ChartNote, habahiro: boolean): ChartNote {
  if (!noteOutsideStandardLanes(note, habahiro)) return note;
  const spanWidth = noteSpanWidth(note, habahiro);
  const width = Math.min(STANDARD_LANE_MAX - STANDARD_LANE_MIN + 1, spanWidth);
  const [low, high] = noteLaneSpan(note, habahiro, width);
  const shift = low < STANDARD_LANE_MIN ? STANDARD_LANE_MIN - low : high > STANDARD_LANE_MAX ? STANDARD_LANE_MAX - high : 0;
  return { ...note, ...(width < spanWidth ? { width } : {}), lane: Number((note.lane + shift).toFixed(6)) };
}

/** `habahiro`: whether the chart's wide notes count (its HABAHIRO header), see noteSpanWidth. */
export function isChartUsingExGarupa(input: ChartStateLike, { habahiro }: { habahiro: boolean }): boolean {
  const noteById = new Map(input.notes.map((note) => [note.id, note] as const));
  return (
    (input.svEvents?.length ?? 0) > 0 ||
    input.notes.some((note) => noteOutsideStandardLanes(note, habahiro)) ||
    input.notes.some((note) => noteOffLaneGrid(note, habahiro)) ||
    input.notes.some(noteUsesNonGlobalTimingGroup) ||
    input.slideChains.some(chainUsesNonGlobalTimingGroup) ||
    (input.svEvents ?? []).some(eventUsesNonGlobalTimingGroup) ||
    input.slideChains.some((chain) => slideChainUsesExGarupa(chain, noteById))
  );
}

export function isChartUsingHabahiro(input: ChartStateLike): boolean {
  return input.notes.some(
    (note) => !isDirectionalNoteType(note.type) && normalizeNoteWidth(note.width) > 1,
  );
}

/**
 * Regress SP-only chart features back to a standard chart:
 * 1) Directional flick -> flick
 * 2) Hidden slide nodes are removed; a slide left with fewer than two nodes is dissolved and its
 *    remaining node stays as an ordinary note.
 */
export function regressChartWithoutSpRhythm(input: ChartStateLike): ChartStateLike {
  const hiddenIds = new Set(input.notes.filter((note) => note.type === "hidden").map((note) => note.id));
  const nextNotes = input.notes
    .filter((note) => !hiddenIds.has(note.id))
    .map(degradeDirectionalToFlick);
  const slideChains = input.slideChains
    .map((chain) => ({ ...chain, noteIds: chain.noteIds.filter((id) => !hiddenIds.has(id)) }))
    .filter((chain) => chain.noteIds.length >= 2);

  return {
    ...input,
    notes: nextNotes,
    slideChains,
  };
}

function regressExGarupaHead(note: ChartNote): ChartNote {
  if (note.type === "flick" || isDirectionalNoteType(note.type)) {
    return { ...note, type: "single", width: normalizeNoteWidth(note.width), timingGroup: undefined };
  }
  return { ...note, timingGroup: undefined };
}

function regressExGarupaMiddle(note: ChartNote): ChartNote {
  if (note.type === "single" || note.type === "hidden") {
    return { ...note, timingGroup: undefined };
  }
  return { ...note, type: "single", width: normalizeNoteWidth(note.width), timingGroup: undefined };
}

function regressExGarupaTail(note: ChartNote): ChartNote {
  return { ...note, timingGroup: undefined };
}

/**
 * Outside ExGarupa a visible note sits on the lane grid: odd widths and directional notes round (half up) to a whole
 * lane, even widths (which need HABAHIRO, see noteSpanWidth) to a half lane. Hidden nodes keep their lane, where their
 * line passes.
 */
function snapExGarupaLane(note: ChartNote, habahiro: boolean): ChartNote {
  if (note.type === "hidden") return note;
  const half = !isDirectionalNoteType(note.type) && noteSpanWidth(note, habahiro) % 2 === 0;
  const lane = half ? Math.round(note.lane - 0.5 + 1e-9) + 0.5 : Math.round(note.lane + 1e-9);
  return lane === note.lane ? note : { ...note, lane };
}

/** A visible note off the lane grid, which only ExGarupa can place. */
function noteOffLaneGrid(note: ChartNote, habahiro: boolean): boolean {
  return Math.abs(snapExGarupaLane(note, habahiro).lane - note.lane) > 1e-6;
}

/** Snapping can bring notes together: of notes outside a Slide that end up alike in every respect, the first stays. */
function dropExactDuplicates(notes: ChartNote[], slideNoteIds: ReadonlySet<string>, habahiro: boolean): ChartNote[] {
  const seen = new Set<string>();
  return notes.filter((note) => {
    if (slideNoteIds.has(note.id)) return true;
    const key = [note.type, note.beat.toFixed(6), note.lane.toFixed(6), noteSpanWidth(note, habahiro),
      note.endBeat?.toFixed(6) ?? "", note.endLane?.toFixed(6) ?? ""].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function regressChartWithoutExGarupa(input: ChartStateLike, { habahiro }: { habahiro: boolean }): ChartStateLike {
  const originalById = new Map(input.notes.map((note) => [note.id, note] as const));
  const nextNoteById = new Map<string, ChartNote>();
  const keptSlideChains: SlideChain[] = [];

  for (const chain of input.slideChains) {
    const existingIds = chain.noteIds.filter((id) => originalById.has(id));
    let firstVisible = existingIds.findIndex((id) => originalById.get(id)?.type !== "hidden");
    if (firstVisible < 0) {
      continue;
    }
    let lastVisible = -1;
    for (let index = existingIds.length - 1; index >= 0; index -= 1) {
      if (originalById.get(existingIds[index])?.type !== "hidden") {
        lastVisible = index;
        break;
      }
    }
    if (lastVisible < firstVisible) {
      continue;
    }

    const keptIds = existingIds.slice(firstVisible, lastVisible + 1);
    if (keptIds.length < 2) {
      continue;
    }
    keptSlideChains.push({
      ...chain,
      noteIds: keptIds,
      timingGroup: normalizeNoteTimingGroup(GLOBAL_TIMING_GROUP_ID),
    });

    for (let index = 0; index < keptIds.length; index += 1) {
      const id = keptIds[index];
      const note = originalById.get(id);
      if (!note) {
        continue;
      }
      if (index === 0) {
        nextNoteById.set(id, regressExGarupaHead(note));
      } else if (index === keptIds.length - 1) {
        nextNoteById.set(id, regressExGarupaTail(note));
      } else {
        nextNoteById.set(id, regressExGarupaMiddle(note));
      }
    }
  }

  const slideNoteIds = new Set(keptSlideChains.flatMap((chain) => chain.noteIds));
  for (const note of input.notes) {
    if (slideNoteIds.has(note.id)) {
      continue;
    }
    if (note.type === "hidden") {
      continue;
    }
    nextNoteById.set(note.id, { ...note, timingGroup: undefined });
  }

  return {
    ...input,
    notes: dropExactDuplicates(input.notes
      .map((note) => nextNoteById.get(note.id))
      .filter((note): note is ChartNote => note !== undefined)
      .map((note) => snapExGarupaLane(note, habahiro))
      .map((note) => clampNoteToStandardLanes(note, habahiro)), slideNoteIds, habahiro),
    slideChains: keptSlideChains,
    svEvents: [],
    timingGroups: {
      [GLOBAL_TIMING_GROUP_ID]: { sv: [] },
    },
  };
}

/**
 * Regress habahiro chart style by forcing non-directional note width to 1. A visible note keeps the lane the original
 * keeps for a wide note, the left middle lane of an even width; a Hidden node keeps its centre, where its line passes.
 */
export function regressChartWithoutHabahiro(input: ChartStateLike): ChartStateLike {
  const nextNotes = input.notes.map((note) => {
    if (isDirectionalNoteType(note.type)) {
      return {
        ...note,
        width: normalizeNoteWidth(note.width),
      };
    }
    return {
      ...note,
      lane: note.type === "hidden" ? note.lane : Number((noteLaneSpanStart(note.type, note.lane, normalizeNoteWidth(note.width))
        + Math.floor((normalizeNoteWidth(note.width) - 1) / 2)).toFixed(6)),
      width: 1,
    };
  });

  return {
    ...input,
    notes: nextNotes,
  };
}
