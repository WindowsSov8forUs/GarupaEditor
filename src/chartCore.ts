import { DEFAULT_SIMULATOR_MENU_SETTINGS, normalizeSimulatorMenuSettings, type SimulatorMenuSettings } from "./app/simulator/menuSettings";
import {
  DEFAULT_SKIN_SELECTION,
  normalizeSkinSelection,
  type SkinSelection,
} from "./skinLoader";
import { getDifficultyStyle as getDifficultyStyleFromMap } from "./difficultyStyle";

const BASE_LANE_WIDTH = 48;
const DEFAULT_PLAYFIELD_ZOOM = 1;

function resolveLaneWidth(zoom: number = DEFAULT_PLAYFIELD_ZOOM): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : DEFAULT_PLAYFIELD_ZOOM;
  const snapped = Math.max(2, Math.round(BASE_LANE_WIDTH * safeZoom));
  return snapped % 2 === 0 ? snapped : snapped + 1;
}

export const LANE_WIDTH = resolveLaneWidth(DEFAULT_PLAYFIELD_ZOOM);
export const BEAT_HEIGHT = 500;

export const LANE_COUNT_OPTIONS = [7, 9, 11, 13] as const;
export const DIFFICULTY_OPTIONS = ["EASY", "NORMAL", "HARD", "EXPERT", "SPECIAL"] as const;

type LaneCount = (typeof LANE_COUNT_OPTIONS)[number];
type Difficulty = (typeof DIFFICULTY_OPTIONS)[number];
/**
 * Editor tools. Note types place that note; "slide" builds a Slide node by node; "long" places a Long (head and tail
 * on one lane, half a beat apart); "middle" inserts a node into a Slide's connection line, and in ExGarupa places a
 * lone middle node (a hidden head, the node and a hidden tail on one beat and lane); "curve" applies the curve tool's
 * shape preset to a pressed Slide segment. Long and Slide both draw the green long-note sprite; Middle draws the slide
 * middle-node sprite.
 */
export type EditorTool = NoteType | "long" | "middle" | "curve" | "bpm" | "sv" | "laneChange" | "copy" | "paste";
export const GLOBAL_TIMING_GROUP_ID = "#Global";
/** The global timing group's name in the editor; the chart formats also read "#0" and 0 as the global group. */
export const GLOBAL_TIMING_GROUP_DISPLAY_NAME = "#0";
export type ChartTimingGroupId = string;

export type NoteType =
  | "single"
  | "flick"
  | "skill"
  | "directional_flick_left"
  | "directional_flick_right"
  | "slide"
  | "hidden";

export interface ChartMetadata {
  isFullLength: boolean;
  title: string;
  artist: string;
  charter: string;
  difficulty: Difficulty;
  difficultyLevel: string;
  bpm: number;
  offsetMs: number;
  mvOffsetMs: number;
}

export interface ChartSettings {
  laneCount: LaneCount;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  /** Chart header `#HABAHIRO`: multi-width notes belong to this chart. */
  habahiro?: true;
  /** Beats of the `#LANE_CHANGE` commands; only valid with `habahiro`. */
  laneChangeBeats?: number[];
}

/** One selector's remembered song and the list order it was chosen from. */
export interface MusicSelectionMemory { id: number; order: number[] }
/**
 * Song select state the original persists for Solo: SaveToCache (band, other, sort, level),
 * SaveSelectedDifficulty, the folder, and the All / other-category selection caches.
 */
export interface OfficialMusicSelectionCache {
  difficulty: "EASY" | "NORMAL" | "HARD" | "EXPERT" | "SPECIAL";
  band: number; extension: number; sort: number; minimum: number; maximum: number; category: number;
  all: MusicSelectionMemory | null; other: MusicSelectionMemory | null;
}

export interface EditorOptionSettings {
  musicSelectionSource: "bestdori" | "ayachan" | "official";
  officialMusicSelection: OfficialMusicSelectionCache | null;
  simulatorSettings: SimulatorMenuSettings;
  rhythmNoteSizePercent: number;
  rhythmNoteSpeed: number;
  longLineBrightnessPercent: number;
  clickEffectEnabled: boolean;
  simultaneousLineEnabled: boolean;
  colorAssistEnabled: boolean;
  mirrorEnabled: boolean;
  noteSeVolumePercent: number;
  verticalScalePercent: number;
  spRhythmNoteEnabled: boolean;
  exGarupaEnabled: boolean;
}

export interface ChartNote {
  id: string;
  type: NoteType;
  lane: number;
  beat: number;
  timingGroup?: ChartTimingGroupId;
  width?: number;
  endBeat?: number;
  endLane?: number;
}

export interface ChartBpmEvent {
  id: string;
  beat: number;
  bpm: number;
}

export interface ChartSvEvent {
  id: string;
  beat: number;
  value: number;
  timingGroup: ChartTimingGroupId;
}

export interface ChartTimingGroup {
  sv: ChartSvEvent[];
}

export type ChartTimingGroupMap = Record<ChartTimingGroupId, ChartTimingGroup>;

interface ChartSkinInfo {
  name: string;
  assetPath: string;
  rhythmType?: string;
  directionalType?: string;
  rhythmSeType?: string;
  directionalSeType?: string;
  bgType?: string;
  fieldType?: string;
  judgeType?: string;
  rhythmRipName?: string;
  directionalRipName?: string;
  rhythmSeRipName?: string;
  directionalSeRipName?: string;
  bgSkinRipName?: string;
  fieldSkinRipName?: string;
  judgeSkinRipName?: string;
  rhythmServer?: string;
  directionalServer?: string;
  rhythmSeServer?: string;
  directionalSeServer?: string;
  bgSkinServer?: string;
  fieldSkinServer?: string;
  judgeSkinServer?: string;
}

export interface WindowPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

interface NoteSpec {
  label: string;
  icon: string;
  hotkey: string;
  color: string;
  hasTail: boolean;
}

interface BpmTimelineNode {
  beat: number;
  bpm: number;
  timeSec: number;
}

export const NOTE_TYPES: NoteType[] = [
  "single",
  "flick",
  "skill",
  "slide",
  "directional_flick_right",
  "directional_flick_left",
];

export const NOTE_SPECS: Record<NoteType, NoteSpec> = {
  single: {
    label: "Single",
    icon: "S",
    hotkey: "1",
    color: "#53d8ff",
    hasTail: false,
  },
  flick: {
    label: "Flick",
    icon: "F",
    hotkey: "2",
    color: "#ffd166",
    hasTail: false,
  },
  skill: {
    label: "Skill",
    icon: "K",
    hotkey: "3",
    color: "#6fd0ff",
    hasTail: false,
  },
  slide: {
    label: "Slide",
    icon: "L",
    hotkey: "4",
    color: "#4af2a1",
    hasTail: true,
  },
  directional_flick_right: {
    label: "Right Flick",
    icon: "R",
    hotkey: "5",
    color: "#f7b267",
    hasTail: false,
  },
  directional_flick_left: {
    label: "Left Flick",
    icon: "L",
    hotkey: "6",
    color: "#f7b267",
    hasTail: false,
  },
  hidden: {
    label: "Hidden",
    icon: "H",
    hotkey: "-",
    color: "#5d6678",
    hasTail: false,
  },
};

const DIRECTIONAL_NOTE_TYPES: readonly NoteType[] = [
  "directional_flick_left",
  "directional_flick_right",
];

export const WINDOW_SIZE_PRESETS: WindowPreset[] = [
  { id: "hd", label: "1280 x 720 (HD)", width: 1280, height: 720 },
  { id: "wxga", label: "1366 x 768 (Laptop)", width: 1366, height: 768 },
  { id: "hdplus", label: "1600 x 900 (HD+)", width: 1600, height: 900 },
  { id: "fhd", label: "1920 x 1080 (Full HD)", width: 1920, height: 1080 },
];
export const DEFAULT_WINDOW_PRESET_ID = WINDOW_SIZE_PRESETS[1]!.id;
export const DEFAULT_PLAYBACK_WINDOW_PRESET_ID = WINDOW_SIZE_PRESETS[0]!.id;

export const DEFAULT_METADATA: ChartMetadata = {
  isFullLength: false,
  title: "Untitled",
  artist: "Unknown Artist",
  charter: "Your Name",
  difficulty: "EXPERT",
  difficultyLevel: "26",
  bpm: 120,
  offsetMs: 0,
  mvOffsetMs: 0,
};

export const DEFAULT_SETTINGS: ChartSettings = {
  laneCount: 7,
  timeSignatureNumerator: 4,
  timeSignatureDenominator: 4,
};

export const DEFAULT_EDITOR_OPTION_SETTINGS: EditorOptionSettings = {
  musicSelectionSource: "bestdori",
  officialMusicSelection: null,
  simulatorSettings: DEFAULT_SIMULATOR_MENU_SETTINGS,
  rhythmNoteSizePercent: 100,
  rhythmNoteSpeed: 9.7,
  longLineBrightnessPercent: 80,
  clickEffectEnabled: true,
  simultaneousLineEnabled: true,
  colorAssistEnabled: true,
  mirrorEnabled: false,
  noteSeVolumePercent: 70,
  verticalScalePercent: 100,
  spRhythmNoteEnabled: true,
  exGarupaEnabled: true,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function toFinite(value: unknown, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function quantizeBeat(value: number, snap: number): number {
  const scaled = Math.round(value * snap);
  return Number((scaled / snap).toFixed(6));
}

export function approxEq(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

export function normalizeLaneCount(value: number): LaneCount {
  if (value <= 7) {
    return 7;
  }
  if (value <= 9) {
    return 9;
  }
  if (value <= 11) {
    return 11;
  }
  return 13;
}

function normalizeDifficulty(value: unknown): Difficulty {
  if (typeof value !== "string") {
    return DEFAULT_METADATA.difficulty;
  }
  const normalized = value.trim().toUpperCase();
  return (DIFFICULTY_OPTIONS as readonly string[]).includes(normalized)
    ? (normalized as Difficulty)
    : DEFAULT_METADATA.difficulty;
}

export function normalizeDifficultyLevel(value: unknown): string {
  const fallback = Math.max(0, Math.min(99, Math.round(toFinite(DEFAULT_METADATA.difficultyLevel, 0))));
  const normalized = Math.round(toFinite(value, fallback));
  return String(Math.max(0, Math.min(99, normalized)));
}

export function normalizePositiveInt(value: unknown, fallback: number): number {
  const normalized = Math.round(toFinite(value, fallback));
  return Math.max(1, normalized);
}

export function normalizeTimingGroup(value: unknown, fallback: ChartTimingGroupId = GLOBAL_TIMING_GROUP_ID): ChartTimingGroupId {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === GLOBAL_TIMING_GROUP_ID || trimmed === GLOBAL_TIMING_GROUP_DISPLAY_NAME) {
      return GLOBAL_TIMING_GROUP_ID;
    }
    if (/^#[A-Za-z0-9 -]+$/.test(trimmed)) {
      return trimmed;
    }
    return fallback;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const normalized = Math.max(0, Math.round(value));
    return normalized === 0 ? GLOBAL_TIMING_GROUP_ID : `#${normalized}`;
  }
  return fallback;
}

/**
 * Timing groups are numbered: the global group is #0 (stored as GLOBAL_TIMING_GROUP_ID, as the chart formats and the
 * simulator expect) and the others are #1, #2, …. A new group takes the smallest free number, filling gaps.
 */
const NUMBERED_TIMING_GROUP_PATTERN = /^#[1-9]\d*$/;

/** The name a timing group is shown under: #0 for the global group, its own #n otherwise. */
export function timingGroupDisplayName(id: ChartTimingGroupId): string {
  return id === GLOBAL_TIMING_GROUP_ID ? GLOBAL_TIMING_GROUP_DISPLAY_NAME : id;
}

/** An SV event's bubble text: its timing group ("SV #n", #0 for the global group) over its value ("× v"). */
export function svEventBubbleLines(timingGroup: unknown, value: number): [string, string] {
  return [`SV ${timingGroupDisplayName(normalizeTimingGroup(timingGroup, GLOBAL_TIMING_GROUP_ID))}`,
    `× ${Number(value.toFixed(2))}`];
}

/** The smallest #n (n ≥ 1) not among `used`. */
export function nextTimingGroupId(used: Iterable<ChartTimingGroupId>): ChartTimingGroupId {
  const taken = new Set(used);
  let index = 1;
  while (taken.has(`#${index}`)) {
    index += 1;
  }
  return `#${index}`;
}

/** Timing group ids in display order: #0 first, then #1, #2, … by number. */
export function sortTimingGroupIds(ids: Iterable<ChartTimingGroupId>): ChartTimingGroupId[] {
  const order = (id: ChartTimingGroupId) => id === GLOBAL_TIMING_GROUP_ID ? 0 : Number(id.slice(1)) || Number.MAX_SAFE_INTEGER;
  return [...new Set(ids)].sort((left, right) => order(left) - order(right) || left.localeCompare(right));
}

/**
 * Brings loaded chart data to the numbered scheme: a timing group named anything but #0 / #n is renamed to the
 * smallest free number, in order of first use (group map, SV events, notes, slide chains). Data already numbered is
 * returned unchanged. Works on whichever of `svEvents` / `timingGroups` the data carries.
 */
export function renumberTimingGroups<T extends {
  notes: Array<{ timingGroup?: string }>;
  slideChains: Array<{ timingGroup?: string }>;
  svEvents?: Array<{ timingGroup?: string }>;
  timingGroups?: ChartTimingGroupMap;
}>(input: T): T {
  const seen: ChartTimingGroupId[] = [];
  const see = (value: unknown) => {
    const id = normalizeTimingGroup(value, GLOBAL_TIMING_GROUP_ID);
    if (!seen.includes(id)) seen.push(id);
  };
  Object.keys(input.timingGroups ?? {}).forEach(see);
  input.svEvents?.forEach((item) => see(item.timingGroup));
  input.notes.forEach((item) => see(item.timingGroup));
  input.slideChains.forEach((item) => see(item.timingGroup));
  const isNumbered = (id: ChartTimingGroupId) => id === GLOBAL_TIMING_GROUP_ID || NUMBERED_TIMING_GROUP_PATTERN.test(id);
  const named = seen.filter((id) => !isNumbered(id));
  if (named.length === 0) {
    return input;
  }
  const used = seen.filter(isNumbered);
  const rename = new Map<ChartTimingGroupId, ChartTimingGroupId>();
  for (const id of named) {
    const next = nextTimingGroupId(used);
    used.push(next);
    rename.set(id, next);
  }
  const mapId = (value: unknown) => {
    const id = normalizeTimingGroup(value, GLOBAL_TIMING_GROUP_ID);
    return rename.get(id) ?? id;
  };
  const retag = <I extends { timingGroup?: string }>(item: I): I => {
    if (item.timingGroup === undefined) return item;
    const target = mapId(item.timingGroup);
    return target === item.timingGroup ? item : { ...item, timingGroup: target };
  };
  const result = { ...input, notes: input.notes.map(retag), slideChains: input.slideChains.map(retag) };
  if (input.svEvents) {
    result.svEvents = input.svEvents.map(retag);
  }
  if (input.timingGroups) {
    const timingGroups: ChartTimingGroupMap = {};
    for (const [id, group] of Object.entries(input.timingGroups)) {
      const target = mapId(id);
      timingGroups[target] = { sv: group.sv.map((event) => ({ ...event, timingGroup: target })) };
    }
    result.timingGroups = timingGroups;
  }
  return result;
}

export function normalizeNoteTimingGroup(value: unknown): ChartTimingGroupId | undefined {
  const normalized = normalizeTimingGroup(value, GLOBAL_TIMING_GROUP_ID);
  return normalized === GLOBAL_TIMING_GROUP_ID ? undefined : normalized;
}

export function ensureTimingGroups(value: unknown): ChartTimingGroupMap {
  const groups: ChartTimingGroupMap = {
    [GLOBAL_TIMING_GROUP_ID]: { sv: [] },
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return groups;
  }
  for (const [rawId, rawGroup] of Object.entries(value as Record<string, unknown>)) {
    const id = normalizeTimingGroup(rawId, GLOBAL_TIMING_GROUP_ID);
    if (id === GLOBAL_TIMING_GROUP_ID && rawId !== GLOBAL_TIMING_GROUP_ID) {
      continue;
    }
    const rawSv = rawGroup && typeof rawGroup === "object" && !Array.isArray(rawGroup)
      ? (rawGroup as { sv?: unknown }).sv
      : [];
    const sv = Array.isArray(rawSv)
      ? rawSv
        .map((event) => normalizeSvEvent({ ...(event as Partial<ChartSvEvent>), timingGroup: id }, 1, 1))
        .filter((event): event is ChartSvEvent => event !== null)
      : [];
    groups[id] = { sv: sortSvEvents(sv) };
  }
  if (!groups[GLOBAL_TIMING_GROUP_ID]) {
    groups[GLOBAL_TIMING_GROUP_ID] = { sv: [] };
  }
  return groups;
}

const flattenedTimingGroups = new WeakMap<ChartTimingGroupMap, ChartSvEvent[]>();

/**
 * All SV events of an editor timing group map (already normalized), sorted. The same map always gives the same
 * array, and events keep their identity, so an edit can tell untouched events and groups apart.
 */
export function flattenTimingGroups(timingGroups: ChartTimingGroupMap): ChartSvEvent[] {
  const cached = flattenedTimingGroups.get(timingGroups);
  if (cached) {
    return cached;
  }
  const events: ChartSvEvent[] = [];
  for (const [groupId, group] of Object.entries(timingGroups)) {
    for (const event of group.sv) {
      events.push(event.timingGroup === groupId ? event : { ...event, timingGroup: groupId });
    }
  }
  const sorted = sortSvEvents(events);
  flattenedTimingGroups.set(timingGroups, sorted);
  return sorted;
}

/**
 * The timing groups after an SV edit, given the edited list of all SV events. A group whose events are unchanged
 * keeps its object. A group that loses its last SV event is removed unless `keepEmptied(id)` (the global group always
 * stays); groups that were already empty are left alone. Returns `previous` itself when nothing changed.
 */
export function applySvEventsToTimingGroups(
  previous: ChartTimingGroupMap,
  events: readonly ChartSvEvent[],
  keepEmptied: (id: ChartTimingGroupId) => boolean,
): ChartTimingGroupMap {
  const grouped = new Map<ChartTimingGroupId, ChartSvEvent[]>();
  for (const event of events) {
    const id = normalizeTimingGroup(event.timingGroup, GLOBAL_TIMING_GROUP_ID);
    const list = grouped.get(id) ?? [];
    list.push(event.timingGroup === id ? event : { ...event, timingGroup: id });
    grouped.set(id, list);
  }
  let changed = false;
  const next: ChartTimingGroupMap = {};
  for (const [id, group] of Object.entries(previous)) {
    const list = grouped.get(id);
    grouped.delete(id);
    if (!list) {
      if (group.sv.length === 0) {
        next[id] = group;
        continue;
      }
      changed = true;
      if (id === GLOBAL_TIMING_GROUP_ID || keepEmptied(id)) {
        next[id] = { sv: [] };
      }
      continue;
    }
    const sorted = sortSvEvents(list);
    if (sorted.length === group.sv.length && sorted.every((event, index) => event === group.sv[index])) {
      next[id] = group;
    } else {
      next[id] = { sv: sorted };
      changed = true;
    }
  }
  for (const [id, list] of grouped) {
    next[id] = { sv: sortSvEvents(list) };
    changed = true;
  }
  return changed ? next : previous;
}

/** A timing group map from a flat SV list (legacy caches); every group with events gets an entry, #0 always. */
export function buildTimingGroupsFromSvEvents(events: readonly ChartSvEvent[]): ChartTimingGroupMap {
  const groups: ChartTimingGroupMap = {
    [GLOBAL_TIMING_GROUP_ID]: { sv: [] },
  };
  for (const event of events) {
    const groupId = normalizeTimingGroup(event.timingGroup, GLOBAL_TIMING_GROUP_ID);
    const group = groups[groupId] ?? { sv: [] };
    group.sv.push({ ...event, timingGroup: groupId });
    groups[groupId] = group;
  }
  for (const [groupId, group] of Object.entries(groups)) {
    groups[groupId] = { sv: sortSvEvents(group.sv) };
  }
  return groups;
}

function normalizeBpmValue(value: unknown, fallback: number): number {
  const numeric = toFinite(value, fallback);
  return Number(numeric.toFixed(6));
}

function toTimingBpm(value: number, fallback: number): number {
  const fallbackNumeric = toFinite(fallback, DEFAULT_METADATA.bpm);
  const fallbackNonZero =
    Math.abs(fallbackNumeric) < 0.001
      ? (fallbackNumeric < 0 ? -0.001 : 0.001)
      : fallbackNumeric;
  const numeric = toFinite(value, fallbackNonZero);
  if (Math.abs(numeric) < 0.001) {
    return fallbackNonZero;
  }
  return numeric;
}

export function isDirectionalNoteType(type: NoteType): boolean {
  return DIRECTIONAL_NOTE_TYPES.includes(type);
}

/**
 * The first lane of a note `spanLanes` wide on `lane`: a Directional runs from its lane toward its arrow; any other
 * note is centred on its lane (between two lanes for an even width), so it starts (spanLanes − 1) / 2 lanes left.
 */
export function noteLaneSpanStart(type: NoteType, lane: number, spanLanes: number): number {
  if (type === "directional_flick_left") return lane - spanLanes + 1;
  if (type === "directional_flick_right") return lane;
  return lane - (spanLanes - 1) / 2;
}

/**
 * How many lanes a note covers. A Directional has its own width; any other note, Hidden nodes included, has a width
 * only in HABAHIRO (`habahiro`) and is one lane wide otherwise.
 */
export function noteSpanLanes(note: Pick<ChartNote, "type" | "width">, habahiro: boolean): number {
  if (isDirectionalNoteType(note.type)) return normalizeDirectionalWidth(note.width);
  return habahiro ? normalizeRhythmWidth(note.width) : 1;
}

/** The first and last lane a note covers. */
export function noteLaneBounds(note: Pick<ChartNote, "type" | "lane" | "width">, habahiro: boolean): { start: number; end: number } {
  const span = noteSpanLanes(note, habahiro);
  const start = noteLaneSpanStart(note.type, note.lane, span);
  return { start, end: start + span - 1 };
}

/**
 * The lane for a note turned into `type` (`width` wide) from `from`: a Directional keeps the lane a note is placed
 * by (its root, a non-Directional note's first lane) and a non-Directional note starts there, so turning a note into
 * another never leaves whole lanes. `habahiro`: whether non-Directional notes have widths.
 */
export function laneForReplacement(from: Pick<ChartNote, "type" | "lane" | "width">, type: NoteType,
  width: number | undefined, habahiro: boolean): number {
  const spanOf = (noteType: NoteType, noteWidth: number | undefined) =>
    noteSpanLanes({ type: noteType, width: noteWidth }, habahiro);
  // A Hidden node made visible starts on the whole lane nearest its span's start.
  const start = isDirectionalNoteType(from.type) ? from.lane
    : noteLaneSpanStart(from.type, from.lane, spanOf(from.type, from.width));
  const anchor = from.type === "hidden" && type !== "hidden" ? Math.round(start) : start;
  return Number((isDirectionalNoteType(type) ? anchor : anchor + (spanOf(type, width) - 1) / 2).toFixed(6));
}

/**
 * Notes saved before a non-Directional note's lane became its centre (project semantics 1, the legacy chart cache):
 * under HABAHIRO a wide note's lane was the first lane of its span. Without HABAHIRO a note covers one lane, which
 * both readings agree on.
 */
export function centreLegacyWideNoteLanes<T extends Pick<ChartNote, "type" | "lane" | "width" | "endLane">>(
  notes: readonly T[], habahiro: boolean): T[] {
  if (!habahiro) return [...notes];
  return notes.map((note) => {
    const width = normalizeRhythmWidth(note.width);
    if (isDirectionalNoteType(note.type) || width <= 1) return note;
    const shift = (width - 1) / 2;
    return { ...note, lane: Number((note.lane + shift).toFixed(6)),
      ...(typeof note.endLane === "number" ? { endLane: Number((note.endLane + shift).toFixed(6)) } : {}) };
  });
}

/** A non-Directional note given `width` with its first lane kept, so it grows or shrinks on its right; its lane is
 * the new span's centre. */
export function withRhythmWidthKeepingStart<T extends Pick<ChartNote, "lane" | "width">>(note: T, width: number): T {
  const start = note.lane - (normalizeRhythmWidth(note.width) - 1) / 2;
  return { ...note, width, lane: Number((start + (width - 1) / 2).toFixed(6)) };
}

export function isNoteTool(tool: EditorTool): tool is NoteType {
  return tool !== "long" && tool !== "middle" && tool !== "curve" && tool !== "bpm" && tool !== "sv" && tool !== "laneChange" && tool !== "copy"
    && tool !== "paste";
}

/**
 * The note type a tool previews and snaps as: the Long tool shows its head, which is the slide sprite; the Middle tool
 * places a single (drawn with the middle-node sprite).
 */
export function toolPreviewNoteType(tool: EditorTool): NoteType | null {
  if (tool === "long") return "slide";
  if (tool === "middle") return "single";
  return isNoteTool(tool) ? tool : null;
}

function normalizeIncomingNoteType(raw: unknown): NoteType {
  if (typeof raw !== "string") {
    return "single";
  }

  const normalized = raw.trim().toLowerCase();
  if ((NOTE_TYPES as readonly string[]).includes(normalized)) {
    return normalized as NoteType;
  }

  const compact = normalized.replace(/[^a-z]/g, "");

  if (compact === "single") {
    return "single";
  }
  if (compact === "flick") {
    return "flick";
  }
  if (compact === "skill") {
    return "skill";
  }
  if (compact === "slide" || compact === "slidelong" || compact === "directionalslide") {
    return "slide";
  }
  if (compact === "long") {
    return "slide";
  }
  if (compact === "rightdirectionalflick" || compact === "directionalflickright") {
    return "directional_flick_right";
  }
  if (compact === "leftdirectionalflick" || compact === "directionalflickleft") {
    return "directional_flick_left";
  }
  if (compact === "hidden") {
    return "hidden";
  }

  return "single";
}

export function normalizeDirectionalWidth(raw: unknown): number {
  return normalizePositiveInt(raw, 1);
}

/** The widest a Directional is widened to outside HABAHIRO and ExGarupa (the original's widest Multiple Directional). */
export const DIRECTIONAL_WIDTH_LIMIT = 3;

/**
 * A Directional's width after an edit from `previous` to `next`: outside HABAHIRO and ExGarupa (`unlimited` false)
 * widening stops at DIRECTIONAL_WIDTH_LIMIT, silently; a note already wider keeps its width and may still narrow.
 */
export function limitDirectionalWidening(previous: number, next: number, unlimited: boolean): number {
  if (unlimited || next <= previous) return next;
  return Math.min(next, Math.max(previous, DIRECTIONAL_WIDTH_LIMIT));
}

export function normalizeRhythmWidth(raw: unknown): number {
  return clamp(normalizePositiveInt(raw, 1), 1, 7);
}

export function isRhythmWidthEditableType(type: NoteType): boolean {
  return type === "single" || type === "flick" || type === "skill" || type === "slide";
}

export function sortBpmEvents(events: ChartBpmEvent[]): ChartBpmEvent[] {
  return [...events].sort((a, b) => {
    if (!approxEq(a.beat, b.beat)) {
      return a.beat - b.beat;
    }
    // Keep insertion order for same-beat events (stable sort) so import order
    // can deterministically decide which BPM value is collapsed as the top layer.
    return 0;
  });
}

export function sortSvEvents(events: ChartSvEvent[]): ChartSvEvent[] {
  return [...events].sort((a, b) => {
    const leftGroup = normalizeTimingGroup(a.timingGroup, GLOBAL_TIMING_GROUP_ID);
    const rightGroup = normalizeTimingGroup(b.timingGroup, GLOBAL_TIMING_GROUP_ID);
    if (leftGroup !== rightGroup) {
      if (leftGroup === GLOBAL_TIMING_GROUP_ID) {
        return -1;
      }
      if (rightGroup === GLOBAL_TIMING_GROUP_ID) {
        return 1;
      }
      return leftGroup.localeCompare(rightGroup);
    }
    if (!approxEq(a.beat, b.beat)) {
      return a.beat - b.beat;
    }
    return 0;
  });
}

export function normalizeBpmEvent(
  input: Partial<ChartBpmEvent> & { tick?: number },
  beatDivision: number,
  fallbackBpm: number,
): ChartBpmEvent | null {
  const fallbackBeat = toFinite(input.tick, 0) / beatDivision;
  const rawBeat = toFinite(input.beat, fallbackBeat);
  const beat = Math.max(0, Number(rawBeat.toFixed(6)));
  const bpm = normalizeBpmValue(input.bpm, fallbackBpm);

  return {
    id: typeof input.id === "string" && input.id.length > 0 ? input.id : createId(),
    beat,
    bpm,
  };
}

export function normalizeSvEvent(
  input: Partial<ChartSvEvent> & { tick?: number },
  beatDivision: number,
  fallbackValue: number,
): ChartSvEvent | null {
  const fallbackBeat = toFinite(input.tick, 0) / beatDivision;
  const rawBeat = toFinite(input.beat, fallbackBeat);
  const beat = Math.max(0, Number(rawBeat.toFixed(6)));
  const value = Number(toFinite(input.value, fallbackValue).toFixed(6));
  const timingGroup = normalizeTimingGroup(input.timingGroup, GLOBAL_TIMING_GROUP_ID);

  return {
    id: typeof input.id === "string" && input.id.length > 0 ? input.id : createId(),
    beat,
    value,
    timingGroup,
  };
}

export function buildBpmTimeline(baseBpm: number, events: ChartBpmEvent[]): BpmTimelineNode[] {
  const rawBase = normalizeBpmValue(baseBpm, DEFAULT_METADATA.bpm);
  const normalizedBase = rawBase > 0 ? rawBase : DEFAULT_METADATA.bpm;
  const sorted = sortBpmEvents(events);
  const collapsed: BpmTimelineNode[] = [];

  for (const event of sorted) {
    if (collapsed.length > 0 && approxEq(collapsed[collapsed.length - 1].beat, event.beat)) {
      collapsed[collapsed.length - 1] = {
        beat: event.beat,
        bpm: normalizeBpmValue(event.bpm, normalizedBase),
        timeSec: 0,
      };
      continue;
    }
    collapsed.push({
      beat: event.beat,
      bpm: normalizeBpmValue(event.bpm, normalizedBase),
      timeSec: 0,
    });
  }

  if (collapsed.length === 0 || !approxEq(collapsed[0].beat, 0)) {
    collapsed.unshift({ beat: 0, bpm: normalizedBase, timeSec: 0 });
  } else {
    collapsed[0].bpm = normalizeBpmValue(collapsed[0].bpm, normalizedBase);
  }

  for (let index = 1; index < collapsed.length; index += 1) {
    const previous = collapsed[index - 1];
    const current = collapsed[index];
    const deltaBeat = Math.max(0, current.beat - previous.beat);
    const deltaSec = (deltaBeat * 60) / toTimingBpm(previous.bpm, normalizedBase);
    current.timeSec = previous.timeSec + deltaSec;
  }

  return collapsed;
}

export function beatToSeconds(beat: number, timeline: BpmTimelineNode[]): number {
  if (!Array.isArray(timeline) || timeline.length === 0) {
    return Math.max(0, beat) * (60 / DEFAULT_METADATA.bpm);
  }
  const normalizedBeat = Math.max(0, beat);
  // The last node at or before the beat; the timeline is ordered by beat (not by time: a negative BPM runs back).
  let low = 0;
  let high = timeline.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (timeline[middle].beat > normalizedBeat) high = middle - 1;
    else low = middle;
  }
  const segmentIndex = low;
  const segment = timeline[segmentIndex];
  const fallbackBpm = segmentIndex > 0 ? timeline[segmentIndex - 1].bpm : DEFAULT_METADATA.bpm;
  return segment.timeSec + ((normalizedBeat - segment.beat) * 60) / toTimingBpm(segment.bpm, fallbackBpm);
}

function secondsToBeatProjected(seconds: number, timeline: BpmTimelineNode[]): number {
  if (!Array.isArray(timeline) || timeline.length === 0) {
    return 0;
  }
  const normalizedSec = Math.max(0, seconds);
  let segment = timeline[0];
  let segmentIndex = 0;

  for (let index = 1; index < timeline.length; index += 1) {
    if (timeline[index].timeSec > normalizedSec) {
      break;
    }
    segment = timeline[index];
    segmentIndex = index;
  }

  const fallbackBpm = segmentIndex > 0 ? timeline[segmentIndex - 1].bpm : DEFAULT_METADATA.bpm;
  const bpmForTiming = toTimingBpm(segment.bpm, fallbackBpm);
  return segment.beat + (normalizedSec - segment.timeSec) * (bpmForTiming / 60);
}

export function secondsToBeatCandidates(seconds: number, timeline: BpmTimelineNode[]): number[] {
  const normalizedSec = Math.max(0, seconds);
  if (!Array.isArray(timeline) || timeline.length === 0) {
    return [0];
  }

  const candidates: number[] = [];
  for (let index = 0; index < timeline.length; index += 1) {
    const segment = timeline[index];
    const fallbackBpm = index > 0 ? timeline[index - 1].bpm : DEFAULT_METADATA.bpm;
    const bpmForTiming = toTimingBpm(segment.bpm, fallbackBpm);
    const startBeat = Math.max(0, Number(segment.beat));
    const startSec = Number(segment.timeSec);
    const beatPerSecond = bpmForTiming / 60;

    if (!Number.isFinite(startBeat) || !Number.isFinite(startSec) || !Number.isFinite(beatPerSecond) || beatPerSecond === 0) {
      continue;
    }

    const next = index + 1 < timeline.length ? timeline[index + 1] : null;
    if (next) {
      const endBeat = Math.max(startBeat, Number(next.beat));
      if (!Number.isFinite(endBeat) || endBeat < startBeat) {
        continue;
      }
      const endSec = startSec + (endBeat - startBeat) * (60 / bpmForTiming);
      const minSec = Math.min(startSec, endSec) - 1e-6;
      const maxSec = Math.max(startSec, endSec) + 1e-6;
      if (normalizedSec < minSec || normalizedSec > maxSec) {
        continue;
      }
      const beat = startBeat + (normalizedSec - startSec) * beatPerSecond;
      if (beat < startBeat - 1e-6 || beat > endBeat + 1e-6 || !Number.isFinite(beat)) {
        continue;
      }
      const normalizedBeat = Math.max(0, Number(beat.toFixed(6)));
      if (!candidates.some((item) => approxEq(item, normalizedBeat))) {
        candidates.push(normalizedBeat);
      }
      continue;
    }

    if (beatPerSecond > 0 && normalizedSec < startSec - 1e-6) {
      continue;
    }
    if (beatPerSecond < 0 && normalizedSec > startSec + 1e-6) {
      continue;
    }
    const beat = startBeat + (normalizedSec - startSec) * beatPerSecond;
    if (beat < startBeat - 1e-6 || !Number.isFinite(beat)) {
      continue;
    }
    const normalizedBeat = Math.max(0, Number(beat.toFixed(6)));
    if (!candidates.some((item) => approxEq(item, normalizedBeat))) {
      candidates.push(normalizedBeat);
    }
  }

  if (candidates.length === 0) {
    const projected = Math.max(0, Number(secondsToBeatProjected(normalizedSec, timeline).toFixed(6)));
    return [projected];
  }

  return candidates.sort((a, b) => a - b);
}

export function secondsToBeat(seconds: number, timeline: BpmTimelineNode[]): number {
  const candidates = secondsToBeatCandidates(seconds, timeline);
  if (candidates.length === 0) {
    return 0;
  }
  return candidates.reduce((maxBeat, beat) => (beat > maxBeat ? beat : maxBeat), candidates[0]);
}

export function parseSkinSelectionFromDocument(
  skin: Partial<ChartSkinInfo> | undefined,
): SkinSelection | null {
  if (!skin) {
    return null;
  }

  const hasRhythmType = typeof skin.rhythmType === "string";
  const hasDirectionalType = typeof skin.directionalType === "string";
  const hasRhythmSeType = typeof skin.rhythmSeType === "string";
  const hasDirectionalSeType = typeof skin.directionalSeType === "string";
  const hasBgType = typeof skin.bgType === "string";
  const hasFieldType = typeof skin.fieldType === "string";
  const hasJudgeType = typeof skin.judgeType === "string";
  const hasRhythmRipName = typeof skin.rhythmRipName === "string" && skin.rhythmRipName.trim().length > 0;
  const hasDirectionalRipName =
    typeof skin.directionalRipName === "string" && skin.directionalRipName.trim().length > 0;
  const hasRhythmSeRipName = typeof skin.rhythmSeRipName === "string" && skin.rhythmSeRipName.trim().length > 0;
  const hasDirectionalSeRipName =
    typeof skin.directionalSeRipName === "string" && skin.directionalSeRipName.trim().length > 0;
  const hasBgSkinRipName =
    typeof skin.bgSkinRipName === "string" && skin.bgSkinRipName.trim().length > 0;
  const hasFieldSkinRipName =
    typeof skin.fieldSkinRipName === "string" && skin.fieldSkinRipName.trim().length > 0;
  const hasJudgeSkinRipName =
    typeof skin.judgeSkinRipName === "string" && skin.judgeSkinRipName.trim().length > 0;
  const hasRhythmServer = typeof skin.rhythmServer === "string" && skin.rhythmServer.trim().length > 0;
  const hasDirectionalServer = typeof skin.directionalServer === "string" && skin.directionalServer.trim().length > 0;
  const hasRhythmSeServer = typeof skin.rhythmSeServer === "string" && skin.rhythmSeServer.trim().length > 0;
  const hasDirectionalSeServer =
    typeof skin.directionalSeServer === "string" && skin.directionalSeServer.trim().length > 0;
  const hasBgSkinServer = typeof skin.bgSkinServer === "string" && skin.bgSkinServer.trim().length > 0;
  const hasFieldSkinServer = typeof skin.fieldSkinServer === "string" && skin.fieldSkinServer.trim().length > 0;
  const hasJudgeSkinServer = typeof skin.judgeSkinServer === "string" && skin.judgeSkinServer.trim().length > 0;

  let rhythmType: string | undefined = hasRhythmType ? skin.rhythmType : undefined;
  let directionalType: string | undefined = hasDirectionalType ? skin.directionalType : undefined;
  let rhythmSeType: string | undefined = hasRhythmSeType ? skin.rhythmSeType : undefined;
  let directionalSeType: string | undefined = hasDirectionalSeType ? skin.directionalSeType : undefined;
  let bgType: string | undefined = hasBgType ? skin.bgType : undefined;
  let fieldType: string | undefined = hasFieldType ? skin.fieldType : undefined;
  let judgeType: string | undefined = hasJudgeType ? skin.judgeType : undefined;
  if (typeof skin.name === "string") {
    const rhythmMatch = /rhythm-type(\d+)/i.exec(skin.name);
    const directionalMatch = /directional-type(\d+)/i.exec(skin.name);
    const fieldMatch = /field-type(\d+)/i.exec(skin.name);
    if (rhythmType === undefined && rhythmMatch) {
      rhythmType = rhythmMatch[1];
    }
    if (directionalType === undefined && directionalMatch) {
      directionalType = directionalMatch[1];
    }
    if (rhythmSeType === undefined && rhythmMatch) {
      rhythmSeType = rhythmMatch[1];
    }
    if (directionalSeType === undefined && directionalMatch) {
      directionalSeType = directionalMatch[1];
    }
    if (fieldType === undefined && fieldMatch) {
      fieldType = fieldMatch[1];
    }
  }

  if (
    rhythmType === undefined &&
    directionalType === undefined &&
    rhythmSeType === undefined &&
    directionalSeType === undefined &&
    bgType === undefined &&
    fieldType === undefined &&
    judgeType === undefined &&
    !hasRhythmRipName &&
    !hasDirectionalRipName &&
    !hasRhythmSeRipName &&
    !hasDirectionalSeRipName &&
    !hasBgSkinRipName &&
    !hasFieldSkinRipName &&
    !hasJudgeSkinRipName &&
    !hasRhythmServer &&
    !hasDirectionalServer &&
    !hasRhythmSeServer &&
    !hasDirectionalSeServer &&
    !hasBgSkinServer &&
    !hasFieldSkinServer &&
    !hasJudgeSkinServer
  ) {
    return null;
  }

  return normalizeSkinSelection({
    rhythmType: rhythmType ?? DEFAULT_SKIN_SELECTION.rhythmType,
    directionalType: directionalType ?? DEFAULT_SKIN_SELECTION.directionalType,
    rhythmSeType: rhythmSeType ?? DEFAULT_SKIN_SELECTION.rhythmSeType,
    directionalSeType: directionalSeType ?? DEFAULT_SKIN_SELECTION.directionalSeType,
    bgType: bgType ?? DEFAULT_SKIN_SELECTION.bgType,
    fieldType: fieldType ?? DEFAULT_SKIN_SELECTION.fieldType,
    judgeType: judgeType ?? DEFAULT_SKIN_SELECTION.judgeType,
    rhythmRipName: skin.rhythmRipName,
    directionalRipName: skin.directionalRipName,
    rhythmSeRipName: skin.rhythmSeRipName,
    directionalSeRipName: skin.directionalSeRipName,
    bgSkinRipName: skin.bgSkinRipName,
    fieldSkinRipName: skin.fieldSkinRipName,
    judgeSkinRipName: skin.judgeSkinRipName,
    rhythmServer: skin.rhythmServer,
    directionalServer: skin.directionalServer,
    rhythmSeServer: skin.rhythmSeServer,
    directionalSeServer: skin.directionalSeServer,
    bgSkinServer: skin.bgSkinServer,
    fieldSkinServer: skin.fieldSkinServer,
    judgeSkinServer: skin.judgeSkinServer,
  });
}

export function getDifficultyStyle(value: unknown): { fill: string; stroke: string } {
  const normalized = normalizeDifficulty(value);
  return getDifficultyStyleFromMap(normalized);
}

export function getLaneValues(laneCount: LaneCount): number[] {
  const offset = (laneCount - 7) / 2;
  const start = -offset;
  return Array.from({ length: laneCount }, (_, index) => start + index);
}

export function formatBeat(value: number): string {
  const text = value.toFixed(3);
  return text.replace(/\.?0+$/, "");
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) {
    return "0:00";
  }
  const total = Math.round(sec);
  const minute = Math.floor(total / 60).toString();
  const second = (total % 60).toString().padStart(2, "0");
  return `${minute}:${second}`;
}

/**
 * A title as the stem of a default file name: characters a file name cannot hold become "_", and trailing dots
 * and spaces go ("A." would otherwise be saved as "A..json"). An empty result is "chart".
 */
export function sanitizeFileName(input: string): string {
  const safe = input.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().replace(/[. ]+$/, "");
  return safe.length > 0 ? safe : "chart";
}

export function sortNotes(notes: ChartNote[]): ChartNote[] {
  return [...notes].sort((a, b) => {
    if (!approxEq(a.beat, b.beat)) {
      return a.beat - b.beat;
    }
    if (a.lane !== b.lane) {
      return a.lane - b.lane;
    }
    // IDs identify edits; they must not decide same-position note ordering.
    return 0;
  });
}

export function normalizeMetadata(input: Partial<ChartMetadata>): ChartMetadata {
  return {
    isFullLength: input.isFullLength === true,
    title:
      typeof input.title === "string" && input.title.trim() !== ""
        ? input.title
        : DEFAULT_METADATA.title,
    artist:
      typeof input.artist === "string" && input.artist.trim() !== ""
        ? input.artist
        : DEFAULT_METADATA.artist,
    charter:
      typeof input.charter === "string" && input.charter.trim() !== ""
        ? input.charter
        : DEFAULT_METADATA.charter,
    difficulty: normalizeDifficulty(input.difficulty),
    difficultyLevel: normalizeDifficultyLevel(input.difficultyLevel),
    bpm: clamp(toFinite(input.bpm, DEFAULT_METADATA.bpm), 40, 300),
    offsetMs: Math.round(clamp(toFinite(input.offsetMs, DEFAULT_METADATA.offsetMs), -5000, 5000)),
    mvOffsetMs: Math.round(clamp(toFinite(input.mvOffsetMs, DEFAULT_METADATA.mvOffsetMs), -5000, 5000)),
  };
}

export function normalizeSettings(
  input: Partial<ChartSettings> & {
    lanes?: number;
    subdivision?: number;
    beatsPerMeasure?: number;
    beatSnap?: number;
  },
): ChartSettings {
  const laneCount = normalizeLaneCount(
    Math.round(toFinite(input.laneCount ?? input.lanes, DEFAULT_SETTINGS.laneCount)),
  );

  const numerator = normalizePositiveInt(
    input.timeSignatureNumerator ?? input.beatsPerMeasure,
    DEFAULT_SETTINGS.timeSignatureNumerator,
  );

  const denominator = normalizePositiveInt(
    input.timeSignatureDenominator ?? input.subdivision ?? input.beatSnap,
    DEFAULT_SETTINGS.timeSignatureDenominator,
  );

  const laneChangeBeats = Array.isArray(input.laneChangeBeats)
    ? input.laneChangeBeats.filter((beat) => Number.isFinite(beat) && beat >= 0)
    : [];
  return {
    laneCount,
    timeSignatureNumerator: numerator,
    timeSignatureDenominator: denominator,
    ...(input.habahiro === true ? {
      habahiro: true as const,
      ...(laneChangeBeats.length > 0 ? { laneChangeBeats } : {}),
    } : {}),
  };
}

export function normalizeEditorOptionSettings(
  input: Partial<EditorOptionSettings>,
): EditorOptionSettings {
  const rhythmNoteSizePercent = Math.round(
    clamp(toFinite(input.rhythmNoteSizePercent, DEFAULT_EDITOR_OPTION_SETTINGS.rhythmNoteSizePercent), 10, 200),
  );
  const rhythmNoteSpeed = Number(
    clamp(toFinite(input.rhythmNoteSpeed, DEFAULT_EDITOR_OPTION_SETTINGS.rhythmNoteSpeed), 1, 12).toFixed(2),
  );
  const longLineBrightnessPercent = Math.round(
    clamp(
      toFinite(input.longLineBrightnessPercent, DEFAULT_EDITOR_OPTION_SETTINGS.longLineBrightnessPercent),
      10,
      100,
    ),
  );
  const noteSeVolumePercent = clamp(
    toFinite(input.noteSeVolumePercent, DEFAULT_EDITOR_OPTION_SETTINGS.noteSeVolumePercent), 0, 100,
  );
  const verticalScalePercent = Math.round(
    clamp(toFinite(input.verticalScalePercent, DEFAULT_EDITOR_OPTION_SETTINGS.verticalScalePercent), 50, 200),
  );

  return {
    simulatorSettings: normalizeSimulatorMenuSettings(input.simulatorSettings),
    musicSelectionSource: input.musicSelectionSource === "official" || input.musicSelectionSource === "ayachan"
      ? input.musicSelectionSource : "bestdori",
    officialMusicSelection: normalizeOfficialMusicSelectionCache(input.officialMusicSelection),
    rhythmNoteSizePercent,
    rhythmNoteSpeed,
    longLineBrightnessPercent,
    clickEffectEnabled:
      typeof input.clickEffectEnabled === "boolean"
        ? input.clickEffectEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.clickEffectEnabled,
    simultaneousLineEnabled:
      typeof input.simultaneousLineEnabled === "boolean"
        ? input.simultaneousLineEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.simultaneousLineEnabled,
    colorAssistEnabled:
      typeof input.colorAssistEnabled === "boolean"
        ? input.colorAssistEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.colorAssistEnabled,
    mirrorEnabled:
      typeof input.mirrorEnabled === "boolean"
        ? input.mirrorEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.mirrorEnabled,
    noteSeVolumePercent,
    verticalScalePercent,
    spRhythmNoteEnabled:
      typeof input.spRhythmNoteEnabled === "boolean"
        ? input.spRhythmNoteEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.spRhythmNoteEnabled,
    exGarupaEnabled:
      typeof input.exGarupaEnabled === "boolean"
        ? input.exGarupaEnabled
        : DEFAULT_EDITOR_OPTION_SETTINGS.exGarupaEnabled,
  };
}

export function normalizeNote(
  input: Partial<ChartNote> & { tick?: number; endTick?: number },
  settings: ChartSettings,
): ChartNote | null {
  const type = normalizeIncomingNoteType(input.type);
  const lane = Number(toFinite(input.lane, 0).toFixed(6));

  const beatDivision = normalizePositiveInt(settings.timeSignatureDenominator, 1);
  const fallbackBeat = toFinite(input.tick, 0) / beatDivision;
  const beatCandidate = toFinite(input.beat, fallbackBeat);
  const beat = Math.max(0, Number(beatCandidate.toFixed(6)));
  const timingGroup = normalizeNoteTimingGroup(input.timingGroup);

  const normalized: ChartNote = {
    id: typeof input.id === "string" && input.id.length > 0 ? input.id : createId(),
    type,
    lane,
    beat,
  };
  if (timingGroup) {
    normalized.timingGroup = timingGroup;
  }

  if (isDirectionalNoteType(type)) {
    normalized.width = normalizeDirectionalWidth(input.width);
  } else {
    normalized.width = normalizeRhythmWidth(input.width);
  }

  if (NOTE_SPECS[type].hasTail) {
    const beatStep = 1 / beatDivision;
    const fallbackEndBeat = toFinite(input.endTick, (beat + 1) * beatDivision) / beatDivision;
    const rawEndBeat = toFinite(input.endBeat, fallbackEndBeat);
    const endBeat = Math.max(beat + beatStep, Number(rawEndBeat.toFixed(6)));

    const endLane = Number(toFinite(input.endLane, lane).toFixed(6));

    normalized.endBeat = endBeat;
    normalized.endLane = endLane;
  }

  return normalized;
}

function normalizeMusicSelectionMemory(value: unknown): MusicSelectionMemory | null {
  if (!value || typeof value !== "object") return null;
  const { id, order } = value as Partial<MusicSelectionMemory>;
  if (!Number.isSafeInteger(id) || !Array.isArray(order) || order.length > 10000 ||
    !order.every(item => Number.isSafeInteger(item))) return null;
  return { id: id as number, order: [...order] };
}

function normalizeOfficialMusicSelectionCache(value: unknown): OfficialMusicSelectionCache | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Partial<OfficialMusicSelectionCache>;
  const difficulties = ["EASY", "NORMAL", "HARD", "EXPERT", "SPECIAL"] as const;
  const integer = (item: unknown) => Number.isSafeInteger(item) ? item as number : null;
  const band = integer(input.band), extension = integer(input.extension), sort = integer(input.sort), category = integer(input.category);
  if (!difficulties.includes(input.difficulty as typeof difficulties[number]) || band === null || extension === null ||
    sort === null || category === null || !Number.isFinite(input.minimum) || !Number.isFinite(input.maximum)) return null;
  return {
    difficulty: input.difficulty as OfficialMusicSelectionCache["difficulty"], band, extension, sort, category,
    minimum: input.minimum as number, maximum: input.maximum as number,
    all: normalizeMusicSelectionMemory(input.all), other: normalizeMusicSelectionMemory(input.other),
  };
}
