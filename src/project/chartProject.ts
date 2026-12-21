import { isStageAction, type StageAction } from "../simulator/engine/data/stageCommand";
import { centreLegacyWideNoteLanes, type ChartMetadata, type ChartSettings, type ChartNote, type ChartBpmEvent,
  type ChartTimingGroupMap } from "../chartCore";
import type { SlideChain } from "../app/editorHelpers";
import type { ChartMediaResources } from "../resources/selections";
import type { ObservedIntegrity, ResourceRef } from "../resources/contracts";
import { createResourceRef } from "../resources/contracts";
import { UserFacingError } from "../services/userFacingError";

export const PROJECT_FORMAT = "GarupaEditor.ChartProject";
export const PROJECT_VERSION = 1;
/** 2: a non-Directional note's lane is the centre of its lane span (1: under HABAHIRO, its first lane). */
// 3: stage command ids, like note ids, are outside the content hash.
// 4: unused metadata.charter and metadata.offsetMs are removed from projects.
export const PROJECT_SEMANTICS_VERSION = 4;
type StoredVersion = 1 | 2 | 3 | typeof PROJECT_SEMANTICS_VERSION;
type StoredProject<V extends StoredVersion = StoredVersion> = Omit<ChartProject, "semanticsVersion"> & { semanticsVersion: V };
export const PROJECT_MEDIA_ROLES = ["bgm", "cover", "mv", "illustBackground"] as const;
export type ProjectMediaRole = typeof PROJECT_MEDIA_ROLES[number];
/** The editor mode a project was saved in: 基础, SP 音符 or ExGarupa. Opening it switches the editor to that mode. */
export const PROJECT_EDITOR_MODES = ["basic", "special", "exgarupa"] as const;
export type ProjectEditorMode = typeof PROJECT_EDITOR_MODES[number];

export type ProjectStageCommand = StageAction & { readonly id: string; readonly beat: number };

/** Persisted editing data, not a replay of import heuristics or a runtime scene. */
export interface ProjectChart {
  settings: ChartSettings;
  notes: ChartNote[];
  slideChains: SlideChain[];
  bpmEvents: ChartBpmEvent[];
  timingGroups: ChartTimingGroupMap;
  /** Absent selects BPM sync. An authored, empty score still selects command sync. */
  stageCommands?: readonly ProjectStageCommand[];
}
export interface ProjectMedia {
  ref: ResourceRef;
  fileName: string;
  mediaType: string;
  integrity: ObservedIntegrity;
}
export interface ChartProjectDraft {
  projectId: string;
  metadata: ChartMetadata;
  chart: ProjectChart;
  mediaRefs: ChartMediaResources;
  audioFileName: string;
  audioDurationSec: number;
  editorMode?: ProjectEditorMode;
}
export interface ChartProject {
  format: typeof PROJECT_FORMAT;
  schemaVersion: 1;
  semanticsVersion: typeof PROJECT_SEMANTICS_VERSION;
  projectId: string;
  contentHash: string;
  metadata: ChartMetadata;
  chart: ProjectChart;
  media: Record<ProjectMediaRole, ProjectMedia | null>;
  audioFileName: string;
  audioDurationSec: number;
  /** Absent in projects saved before it was recorded; outside the content hash (it is how, not what, to edit). */
  editorMode?: ProjectEditorMode;
}

/** Sort object keys only. Arrays (including same-beat events and connections) keep their order. */
export function canonicalJson(value: unknown): string {
  const encode = (item: unknown): unknown => {
    if (typeof item === "number" && !Number.isFinite(item)) throw new UserFacingError("工程数据包含无效数值。");
    if (Array.isArray(item)) return item.map(encode);
    if (item !== null && typeof item === "object") return Object.fromEntries(
      Object.entries(item).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([k, v]) => [k, encode(v)]),
    );
    return item;
  };
  return JSON.stringify(encode(value));
}
export async function projectHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Identity is deliberately excluded; references are made portable by their content hashes. */
export function projectContent(project: Omit<StoredProject, "contentHash">): unknown {
  const ids = new Map(project.chart.notes.map((note, index) => [note.id, index]));
  return {
    semanticsVersion: project.semanticsVersion, metadata: project.metadata,
    chart: { ...project.chart,
      stageCommands: project.semanticsVersion < 3 ? project.chart.stageCommands
        : project.chart.stageCommands?.map(({ id: _id, ...command }) => command),
      notes: project.chart.notes.map(({ id: _id, ...note }) => note),
      slideChains: project.chart.slideChains.map(({ id: _id, noteIds, ...chain }) => ({ ...chain, noteIds: noteIds.map(id => ids.get(id)) })),
      bpmEvents: project.chart.bpmEvents.map(({ id: _id, ...event }) => event),
      timingGroups: Object.fromEntries(Object.entries(project.chart.timingGroups).map(([id, group]) => [id,
        { ...group, sv: group.sv.map(({ id: _id, ...event }) => event) }])),
    },
    media: Object.fromEntries(PROJECT_MEDIA_ROLES.map(role => [role, project.media[role] === null ? null : {
      mediaType: project.media[role]!.mediaType, integrity: project.media[role]!.integrity,
    }])),
    audioDurationSec: project.audioDurationSec,
  };
}

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UserFacingError(message);
}
const record = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown): v is string => typeof v === "string";
const identifier = (v: unknown): v is string => text(v) && v.length > 0;
const timingGroupId = (value: unknown) => text(value) && /^#[A-Za-z0-9 -]+$/.test(value);
const HASH = /^[A-F0-9]{64}$/;
const PROJECT_MEDIA_ROLE_NAMES: Record<(typeof PROJECT_MEDIA_ROLES)[number], string> =
  { bgm: "音频", cover: "封面", mv: " MV ", illustBackground: "自定义背景" };

function isProjectStageCommand(value: unknown): value is ProjectStageCommand {
  return record(value) && identifier(value.id) && finite(value.beat) && isStageAction(value);
}

function validateStageCommands(value: unknown): asserts value is ProjectStageCommand[] {
  const message = "工程文件中的指令谱数据已损坏。";
  requireValue(Array.isArray(value), message);
  const ids = new Set<string>();
  let previous = 0;
  for (const command of value) {
    requireValue(isProjectStageCommand(command) && !ids.has(command.id) && command.beat >= previous, message);
    ids.add(command.id);
    previous = command.beat;
  }
}

/** Validate structure without sorting, snapping, dropping or replacing persisted values. */
export function validateProject(value: unknown): asserts value is ChartProject {
  validateProjectAt(value, PROJECT_SEMANTICS_VERSION);
}
function validateProjectAt<V extends StoredVersion>(value: unknown, semanticsVersion: V): asserts value is StoredProject<V> {
  requireValue(record(value) && value.format === PROJECT_FORMAT, "不是有效的 .gcp 工程文件。");
  requireValue(value.schemaVersion === PROJECT_VERSION && value.semanticsVersion === semanticsVersion, "不支持该版本的工程文件，请更新 GarupaEditor 后重试。");
  requireValue(identifier(value.projectId) && HASH.test(value.contentHash), "工程文件已损坏（标识或校验无效）。");
  const m = value.metadata, c = value.chart;
  requireValue(record(m) && [m.title, m.artist, m.difficultyLevel].every(text)
    && ["EASY", "NORMAL", "HARD", "EXPERT", "SPECIAL"].includes(m.difficulty)
    && typeof m.isFullLength === "boolean" && [m.bpm, m.mvOffsetMs].every(finite) && m.bpm > 0
    && (semanticsVersion < 4 ? text(m.charter) && finite(m.offsetMs) : !("charter" in m) && !("offsetMs" in m)),
    "工程文件中的歌曲信息已损坏。");
  requireValue(record(c) && record(c.settings) && [c.settings.laneCount, c.settings.timeSignatureNumerator,
    c.settings.timeSignatureDenominator].every(n => finite(n) && n > 0)
    && (c.settings.habahiro === undefined || c.settings.habahiro === true)
    && (c.settings.laneChangeBeats === undefined
      || (c.settings.habahiro === true && Array.isArray(c.settings.laneChangeBeats)
        && c.settings.laneChangeBeats.every((beat: unknown) => finite(beat) && beat >= 0))), "工程文件中的谱面设置已损坏。");
  requireValue(Array.isArray(c.notes) && Array.isArray(c.slideChains) && Array.isArray(c.bpmEvents)
    && record(c.timingGroups), "工程文件中的谱面结构已损坏。");
  const unique = (items: any[], label: string) => {
    const ids = new Set<string>();
    for (const item of items) {
      requireValue(record(item) && identifier(item.id) && !ids.has(item.id), `工程文件中的${label}数据异常（编号重复或缺失）。`); ids.add(item.id);
    }
    return ids;
  };
  if (c.stageCommands !== undefined) validateStageCommands(c.stageCommands);
  const noteIds = unique(c.notes, "音符");
  unique(c.slideChains, "滑条"); unique(c.bpmEvents, " BPM ");
  for (const n of c.notes) {
    requireValue(["single", "flick", "skill", "hidden", "slide", "directional_flick_left", "directional_flick_right"].includes(n.type)
      && finite(n.beat) && finite(n.lane) && (n.width === undefined || finite(n.width))
      && (n.endBeat === undefined || finite(n.endBeat)) && (n.endLane === undefined || finite(n.endLane))
      && (n.timingGroup === undefined || timingGroupId(n.timingGroup)), "工程文件中的音符数据已损坏。");
  }
  for (const chain of c.slideChains) requireValue(Array.isArray(chain.noteIds) && chain.noteIds.length >= 2
    && chain.noteIds.every((id: unknown) => text(id) && noteIds.has(id))
    && (chain.timingGroup === undefined || timingGroupId(chain.timingGroup))
    && (chain.long === undefined || chain.long === true), "工程文件中的滑条连接数据已损坏。");
  for (const b of c.bpmEvents) requireValue(finite(b.beat) && finite(b.bpm) && b.bpm !== 0, "工程文件中的 BPM 数据已损坏。");
  let lastBeat = 0, lastBpm = m.bpm;
  for (const b of c.bpmEvents) if (b.beat >= lastBeat) { lastBeat = b.beat; lastBpm = b.bpm; }
  requireValue(lastBpm > 0, "工程文件无效：末尾 BPM 必须大于 0。");
  for (const [id, group] of Object.entries(c.timingGroups)) {
    requireValue(timingGroupId(id) && record(group) && Array.isArray(group.sv), "工程文件中的时间组数据已损坏。");
    unique(group.sv, " SV ");
    for (const e of group.sv) requireValue(finite(e.beat) && finite(e.value) && e.timingGroup === id, "工程文件中的变速（SV）数据已损坏。");
  }
  requireValue(record(value.media), "工程文件中的媒体清单已损坏。");
  for (const role of PROJECT_MEDIA_ROLES) {
    const media = value.media[role];
    if (media === null) continue;
    requireValue(record(media) && record(media.ref) && createResourceRef(media.ref.id).status === "accepted"
      && text(media.fileName) && identifier(media.mediaType) && record(media.integrity)
      && Number.isSafeInteger(media.integrity.byteLength) && media.integrity.byteLength > 0
      && HASH.test(media.integrity.sha256), `工程文件中的${PROJECT_MEDIA_ROLE_NAMES[role]}信息已损坏。`);
  }
  requireValue(text(value.audioFileName) && finite(value.audioDurationSec) && value.audioDurationSec >= 0, "工程文件中的音频信息已损坏。");
  requireValue(value.editorMode === undefined || PROJECT_EDITOR_MODES.includes(value.editorMode), "工程文件中的编辑模式设置已损坏。");
  canonicalJson(value);
}
export async function readChartProject(json: string): Promise<ChartProject> {
  const project: unknown = JSON.parse(json);
  const legacy = renameLegacyProjectMedia(project);
  const version: StoredVersion = record(project) && (project.semanticsVersion === 1 || project.semanticsVersion === 2 || project.semanticsVersion === 3)
    ? project.semanticsVersion : PROJECT_SEMANTICS_VERSION;
  validateProjectAt(project, version);
  const content = projectContent(project) as { media: Record<string, unknown> };
  if (legacy) {
    // The hash was taken over the old role name; verify it, then rehash.
    const { illustBackground, ...media } = content.media;
    requireValue(await projectHash({ ...content, media: { ...media, stageBackdrop: illustBackground } }) === project.contentHash, "工程文件内容校验失败，文件可能已被修改或损坏。");
  } else requireValue(await projectHash(content) === project.contentHash, "工程文件内容校验失败，文件可能已被修改或损坏。");
  // Only migrate after verifying the original projection, including the original version.
  let metadata: ChartMetadata = project.metadata;
  if (version < 4) {
    const { charter: _charter, offsetMs: _offsetMs, ...rest } = project.metadata as ChartMetadata & { charter?: unknown; offsetMs?: unknown };
    metadata = rest;
  }
  const current: ChartProject = { ...project, semanticsVersion: PROJECT_SEMANTICS_VERSION, metadata };
  if (version === 1) {
    current.chart = { ...project.chart,
      notes: centreLegacyWideNoteLanes(project.chart.notes, project.chart.settings.habahiro === true) };
  }
  if (legacy || version !== PROJECT_SEMANTICS_VERSION) current.contentHash = await projectHash(projectContent(current));
  return current;
}

/** Projects before the rename stored the custom background as stageBackdrop. */
function renameLegacyProjectMedia(project: unknown): boolean {
  if (!record(project) || !record(project.media) || !("stageBackdrop" in project.media)
    || "illustBackground" in project.media) return false;
  const { stageBackdrop, ...media } = project.media;
  project.media = { ...media, illustBackground: stageBackdrop };
  return true;
}
export function projectDraft(project: ChartProject): ChartProjectDraft {
  return { projectId: project.projectId, metadata: project.metadata, chart: project.chart,
    mediaRefs: Object.fromEntries(PROJECT_MEDIA_ROLES.map(role => [role, project.media[role]?.ref ?? null])) as unknown as ChartMediaResources,
    audioFileName: project.audioFileName, audioDurationSec: project.audioDurationSec, editorMode: project.editorMode };
}
