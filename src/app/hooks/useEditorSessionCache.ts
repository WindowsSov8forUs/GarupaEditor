import { isPlainRecord, isRecord } from "../../isRecord";
import { decodeBase64 } from "../../base64";
import { loadEditorSettingsCache, saveEditorSettingsCache } from "../editorSettingsCache";
import { parseSettingsSnapshot, restoreCardSelectionPreferencesFromSnapshot, restoreEditorPreferencesFromSnapshot } from "../editorSettingsSnapshot";
import { useStartupReadiness } from "../startupReadiness";
import { PROJECT_FORMAT, canonicalJson, readChartProject } from "../../project/chartProject";
import { captureChartProject } from "../../project/projectResources";
import { appLog, loggedInvoke as invoke } from "../../logging/applicationLogger";
import { UserFacingError, userFacingReason } from "../../services/userFacingError";
import { useEffect, useRef, useState } from "react";
import {
  GLOBAL_TIMING_GROUP_ID,
  buildTimingGroupsFromSvEvents,
  centreLegacyWideNoteLanes,
  ensureTimingGroups,
  type ChartTimingGroupMap,
  ChartBpmEvent,
  ChartMetadata,
  ChartNote,
  ChartSvEvent,
  EditorOptionSettings,
  ChartSettings,
  WindowPreset,
  renumberTimingGroups,
} from "../../chartCore";
import type { SlideChain } from "../editorHelpers";
import { applyHabahiroLongWidths } from "../habahiroLongWidth";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { createResourceRef, unavailableWorkspaceMediaIds, type ResourceRef } from "../../resources/contracts";
import type { ChartMediaResources } from "../../resources/selections";
import { resolveSimulatorAllPerfectStatusDisplayMode } from "../simulator/preAdaptationContract";
import { restoreSimulatorMenuSettings } from "../simulator/menuSettings";

const SETTINGS_SCHEMA_VERSION = 2;
const MEDIA_NAMES = [["cover", "封面"], ["bgm", "音频"], ["mv", "MV"], ["illustBackground", "自定义背景"]] as const;
const SESSION_AUTOSAVE_DELAY_MS = 1000;
type LoadedEditorChartCache = {
  chartJson: string;
  resourceRefs?: unknown;
  resourceRefsSchemaVersion?: number | null;
  coverDataUrl?: string | null;
  audioBase64?: string | null;
  audioMimeType?: string | null;
  audioFileName?: string | null;
  mvDataUrl?: string | null;
  mvFileName?: string | null;
};

type BestdoriPostTag = {
  type: string;
  data: string;
};

type ChartSnapshotV1 = {
  schemaVersion: number;
  savedAt: string;
  metadata: Partial<ChartMetadata>;
  settings: Partial<ChartSettings>;
  notes: Array<Partial<ChartNote>>;
  slideChains: Array<Partial<SlideChain>>;
  bpmEvents: Array<Partial<ChartBpmEvent>>;
  timingGroups?: ChartTimingGroupMap;
  svEvents?: Array<Partial<ChartSvEvent>>;
  audioFileName?: string;
  audioDurationSec?: number;
};

type SettingsSnapshotV1 = {
  schemaVersion: number;
  savedAt: string;
  appOptionSettings?: Partial<EditorOptionSettings>;
  windowPresetId?: string;
  playbackWindowPresetId?: string;
  playbackFps?: number;
  playbackMvMode?: boolean;
  playbackMvAlphaPercent?: number;
  playbackAllPerfectStatusDisplayMode?: boolean;
  playbackLinePositionPercent?: number;
  playbackFollowEnabled?: boolean;
  editorVerticalZoom?: number;
  uploadCommunityPostContent?: string;
  uploadCommunityPostTags?: BestdoriPostTag[];
  skinSelection?: Record<string, unknown>;
  displayCardId?: string;
  lightBackgroundCardId?: string;
};

type ParsedDataUrl = {
  mimeType: string;
  base64Data: string;
};


function parseDataUrl(dataUrl: string | null | undefined): ParsedDataUrl | null {
  if (typeof dataUrl !== "string" || dataUrl.trim() === "") {
    return null;
  }
  const match = dataUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  if (!match) {
    return null;
  }
  const mimeType = (match[1] ?? "").trim().toLowerCase();
  const base64Data = (match[2] ?? "").trim();
  if (!mimeType || !base64Data) {
    return null;
  }
  return {
    mimeType,
    base64Data,
  };
}

function parseChartMediaResources(value: unknown): ChartMediaResources | null {
  if (!isRecord(value)) return null;
  const parse = (item: unknown): ResourceRef | null | undefined => {
    if (item === null) return null;
    if (!isRecord(item)) return undefined;
    const reference = createResourceRef(item.id);
    return reference.status === "accepted" ? reference.value : undefined;
  };
  const bgm = parse(value.bgm);
  const cover = parse(value.cover);
  const mv = parse(value.mv);
  // Caches before the rename stored the custom background as stageBackdrop;
  // a stage skin named there is dropped, the stage uses its default skin.
  const legacy = value.illustBackground === undefined ? parse(value.stageBackdrop) : undefined;
  const illustBackground = value.illustBackground === undefined
    ? legacy?.id.includes("/ingameskin/bgskin/") === true ? null : legacy
    : parse(value.illustBackground);
  if (bgm === undefined || cover === undefined || mv === undefined || illustBackground === undefined) return null;
  return Object.freeze({ bgm, cover, mv, illustBackground });
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The cached chart's own data cannot be read: no retry gets past it, so the start offers a new project instead. Only
 * failures known to be the data are wrapped; anything else is offered a retry.
 */
class SessionDataError extends Error {
  constructor(readonly reason: unknown) { super("session cache data unreadable"); }
}

function readSessionData<T>(read: () => T): T {
  try { return read(); } catch (error) { throw new SessionDataError(error); }
}

export function useEditorSessionCache(params: any) {
  const {
    project, restoreProject, playSessionActive,
    metadata,
    settings,
    appOptionSettings,
    notes,
    slideChains,
    bpmEvents,
    timingGroups,
    audioFileName,
    audioDurationSec,
    chartMediaResources,
    setChartMediaResources,
    uploadCommunityPostContent,
    uploadCommunityPostTags,
    skinSelection,
    cardSelectionPreferences,
    setCardSelectionPreferences,
    unloadedSavedSkinSelection,
    windowPresetId,
    playbackWindowPresetId,
    playbackFps,
    playbackMvMode,
    playbackMvAlphaPercent,
    playbackAllPerfectStatusDisplayMode,
    playbackLinePositionPercent,
    isPlaybackFollowEnabled,
    editorVerticalZoom,
    WINDOW_SIZE_PRESETS,
    normalizeMetadata,
    normalizeSettings,
    normalizeEditorOptionSettings,
    normalizeSkinSelection,
    normalizeNote,
    normalizeBpmEvent,
    normalizeSvEvent,
    normalizeBaseBpmForWrite,
    normalizeEventBpmForWrite,
    normalizeTimingGroup,
    isLastBeatOrderedBpmNegative,
    sortNotes,
    sortBpmEvents,
    sortSvEvents,
    approxEq,
    createId,
    setMetadata,
    setSettings,
    setAppOptionSettings,
    setNotes,
    setSlideChains,
    setBpmEvents,
    setTimingGroups,
    setAudioFileName,
    setAudioDurationSec,
    setUploadCommunityPostContent,
    setUploadCommunityPostTags,
    setWindowPresetId,
    setPlaybackWindowPresetId,
    setPlaybackFps,
    setPlaybackMvMode,
    setPlaybackMvAlphaPercent,
    setPlaybackAllPerfectStatusDisplayMode,
    setPlaybackLinePositionPercent,
    setPlaybackFollowEnabled,
    restoreEditorVerticalZoom,
    applyWindowPresetById,
    applyBestdoriSkinSelection,
    clearSelection,
    showDialog,
  } = params;
  const resourceManager = useApplicationResourceManager();

  const [didRestoreAttemptFinish, setDidRestoreAttemptFinish] = useState(false);
  const [startupRestoreError, setStartupRestoreError] = useState<{ message: string; newProject: boolean } | null>(null);
  useStartupReadiness("session", didRestoreAttemptFinish, startupRestoreError?.message ?? null,
    startupRestoreError?.newProject ?? false);
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;
  const blockedRestoreProjectIdRef = useRef<string | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastSavedChartFingerprintRef = useRef<string | null>(null);
  /** The lost media the user was last told about (their ids), until a reconciliation passes again. */
  const reportedUnavailableMediaRef = useRef<string | null>(null);
  const lastSavedSettingsFingerprintRef = useRef<string | null>(null);
  const migratedLegacyMediaRefsRef = useRef<readonly ResourceRef[]>(Object.freeze([]));
  const legacyMediaFinalizedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let initialSkinSelection = skinSelection;
      try {
        const [loadedChart, loadedSettingsJson] = await Promise.all([
          invoke<LoadedEditorChartCache | null>("load_editor_chart_cache"),
          loadEditorSettingsCache(),
        ]);
        if (cancelled) {
          return;
        }

        let restoredChart = false;
        let ignoredBaseBpmCount = 0;
        let ignoredEventZeroCount = 0;
        let restoredAppOptionSettings = normalizeEditorOptionSettings({});

        // Settings that cannot be read take their defaults and are named in one notice; they never stop the
        // chart from being restored.
        let settingsNotice: string | null = null;
        const parsedResult = parseSettingsSnapshot(loadedSettingsJson);
        if (parsedResult.corrupt) {
          appLog("error", "settings.cache-unreadable", parsedResult.error !== undefined ? { error: parsedResult.error } : { reason: "root is not an object" });
          settingsNotice = "设置数据已损坏，已恢复为默认设置。";
        }
        const parsedSettings = parsedResult.snapshot;
        if (parsedSettings !== null) {
          const snapshot = parsedSettings as Partial<SettingsSnapshotV1>;
          const appOptions = isPlainRecord(snapshot.appOptionSettings)
            ? (snapshot.appOptionSettings as Partial<EditorOptionSettings>)
            : {};
          const simulator = restoreSimulatorMenuSettings(appOptions.simulatorSettings);
          if (simulator.reset.length > 0) {
            appLog("warn", "settings.simulator-reset", { reset: simulator.reset, value: appOptions.simulatorSettings });
            settingsNotice = `部分游玩设置（${simulator.reset.join("、")}）数据异常，已恢复为默认值。`;
          }
          restoredAppOptionSettings = normalizeEditorOptionSettings({ ...appOptions, simulatorSettings: simulator.settings });
          const nextAppOptionSettings = restoredAppOptionSettings;
          setAppOptionSettings(nextAppOptionSettings);

          const rawWindowPresetId = normalizeOptionalText(snapshot.windowPresetId);
          const firstPresetId =
            Array.isArray(WINDOW_SIZE_PRESETS) && WINDOW_SIZE_PRESETS.length > 0
              ? WINDOW_SIZE_PRESETS[0]?.id
              : null;
          const resolvedWindowPresetId =
            rawWindowPresetId &&
            Array.isArray(WINDOW_SIZE_PRESETS) &&
            WINDOW_SIZE_PRESETS.some((item: WindowPreset) => item.id === rawWindowPresetId)
              ? rawWindowPresetId
              : firstPresetId;
          if (
            resolvedWindowPresetId &&
            Array.isArray(WINDOW_SIZE_PRESETS) &&
            WINDOW_SIZE_PRESETS.some((item: WindowPreset) => item.id === resolvedWindowPresetId)
          ) {
            setWindowPresetId(resolvedWindowPresetId);
            if (typeof applyWindowPresetById === "function") {
              void applyWindowPresetById(resolvedWindowPresetId, { silent: true });
            }
          }

          const rawPlaybackWindowPresetId = normalizeOptionalText(snapshot.playbackWindowPresetId);
          const resolvedPlaybackWindowPresetId =
            rawPlaybackWindowPresetId &&
            Array.isArray(WINDOW_SIZE_PRESETS) &&
            WINDOW_SIZE_PRESETS.some((item: WindowPreset) => item.id === rawPlaybackWindowPresetId)
              ? rawPlaybackWindowPresetId
              : null;
          if (resolvedPlaybackWindowPresetId) {
            setPlaybackWindowPresetId(resolvedPlaybackWindowPresetId);
          }

          const rawPlaybackFps = Number(snapshot.playbackFps);
          const resolvedPlaybackFps = rawPlaybackFps === 120 ? 120 : 60;
          setPlaybackFps(resolvedPlaybackFps);
          const resolvedPlaybackMvMode = snapshot.playbackMvMode === true;
          setPlaybackMvMode(resolvedPlaybackMvMode);
          const rawPlaybackMvAlphaPercent = Number(snapshot.playbackMvAlphaPercent);
          const resolvedPlaybackMvAlphaPercent =
            Number.isFinite(rawPlaybackMvAlphaPercent)
              ? Math.max(30, Math.min(100, Math.round(rawPlaybackMvAlphaPercent / 10) * 10))
              : 100;
          setPlaybackMvAlphaPercent(resolvedPlaybackMvAlphaPercent);
          const resolvedPlaybackAllPerfectStatusDisplayMode =
            resolveSimulatorAllPerfectStatusDisplayMode(snapshot.playbackAllPerfectStatusDisplayMode);
          setPlaybackAllPerfectStatusDisplayMode(resolvedPlaybackAllPerfectStatusDisplayMode);
          const restoredPrefs = restoreEditorPreferencesFromSnapshot(parsedSettings);
          const restoredCardPrefs = restoreCardSelectionPreferencesFromSnapshot(parsedSettings);
          setCardSelectionPreferences(restoredCardPrefs);
          const resolvedPlaybackLinePositionPercent = restoredPrefs.playbackLinePositionPercent;
          setPlaybackLinePositionPercent(resolvedPlaybackLinePositionPercent);
          const resolvedPlaybackFollowEnabled = restoredPrefs.playbackFollowEnabled;
          setPlaybackFollowEnabled(resolvedPlaybackFollowEnabled);
          const resolvedEditorVerticalZoom = restoredPrefs.editorVerticalZoom;
          restoreEditorVerticalZoom(resolvedEditorVerticalZoom);

          const nextUploadCommunityPostContent = normalizeOptionalText(snapshot.uploadCommunityPostContent) ?? "";
          setUploadCommunityPostContent(nextUploadCommunityPostContent);
          const nextUploadCommunityPostTags = (Array.isArray(snapshot.uploadCommunityPostTags)
            ? snapshot.uploadCommunityPostTags
            : [])
            .map((item) => {
              if (!isRecord(item)) {
                return null;
              }
              const type = normalizeOptionalText(item.type);
              const data = normalizeOptionalText(item.data);
              if (!type || !data) {
                return null;
              }
              return { type, data } as BestdoriPostTag;
            })
            .filter((item: BestdoriPostTag | null): item is BestdoriPostTag => item !== null);
          setUploadCommunityPostTags(nextUploadCommunityPostTags);

          const normalizedSkinSelection = isRecord(snapshot.skinSelection)
            ? normalizeSkinSelection(snapshot.skinSelection as Record<string, unknown>)
            : skinSelection;
          if (typeof applyBestdoriSkinSelection === "function" && normalizedSkinSelection) {
            initialSkinSelection = normalizedSkinSelection;
          }

          // Settings repaired on load (settingsNotice) are left unseeded, so the autosave writes the repair back
          // instead of meeting the same broken file, and the same notice, at every start.
          if (settingsNotice === null) lastSavedSettingsFingerprintRef.current = JSON.stringify({
            schemaVersion: SETTINGS_SCHEMA_VERSION,
            appOptionSettings: nextAppOptionSettings,
            windowPresetId: resolvedWindowPresetId,
            playbackWindowPresetId: resolvedPlaybackWindowPresetId,
            playbackFps: resolvedPlaybackFps,
            playbackMvMode: resolvedPlaybackMvMode,
            playbackMvAlphaPercent: resolvedPlaybackMvAlphaPercent,
            playbackAllPerfectStatusDisplayMode: resolvedPlaybackAllPerfectStatusDisplayMode,
            playbackLinePositionPercent: resolvedPlaybackLinePositionPercent,
            playbackFollowEnabled: resolvedPlaybackFollowEnabled,
            editorVerticalZoom: resolvedEditorVerticalZoom,
            uploadCommunityPostContent: nextUploadCommunityPostContent,
            uploadCommunityPostTags: nextUploadCommunityPostTags,
            skinSelection: normalizedSkinSelection,
            ...(restoredCardPrefs.displayCardId ? { displayCardId: restoredCardPrefs.displayCardId } : {}),
            ...(restoredCardPrefs.lightBackgroundCardId ? { lightBackgroundCardId: restoredCardPrefs.lightBackgroundCardId } : {}),
          } as Omit<SettingsSnapshotV1, "savedAt">);
        }

        if (loadedChart && typeof loadedChart.chartJson === "string") {
          const parsedUnknown = readSessionData(() => JSON.parse(loadedChart.chartJson) as unknown);
          if (!isRecord(parsedUnknown)) {
            throw new SessionDataError(new Error("chart cache JSON root must be an object"));
          }
          if (parsedUnknown.format === PROJECT_FORMAT) {
            // Its checks (UserFacingError) and its JSON are the data; anything else (hashing) is not known to be.
            const restored = await readChartProject(loadedChart.chartJson).catch((cause: unknown) => {
              throw cause instanceof UserFacingError || cause instanceof SyntaxError ? new SessionDataError(cause) : cause;
            });
            if (cancelled) return;
            restoreProject(restored);
            restoredChart = true;
          } else {
            if (parsedUnknown.schemaVersion !== 1) throw new SessionDataError(new UserFacingError("不支持的旧谱面缓存版本"));
          const snapshot = parsedUnknown as Partial<ChartSnapshotV1>;
          const nextSettings = normalizeSettings(
            isRecord(snapshot.settings) ? (snapshot.settings as Partial<ChartSettings>) : {},
          );
          const nextBeatDivision = nextSettings.timeSignatureDenominator;

          const snapshotMetadata = isRecord(snapshot.metadata)
            ? (snapshot.metadata as Partial<ChartMetadata>)
            : {};
          const loadedCoverDataUrl = normalizeOptionalText(loadedChart.coverDataUrl);
          const loadedMvDataUrl = normalizeOptionalText(loadedChart.mvDataUrl);
          const loadedAudioBase64 = normalizeOptionalText(loadedChart.audioBase64);
          const loadedAudioMimeType = normalizeOptionalText(loadedChart.audioMimeType) ?? "audio/mpeg";
          const nextMetadataBase = normalizeMetadata(snapshotMetadata);

          // The legacy cache predates centred wide-note lanes.
          const normalizedNotes = centreLegacyWideNoteLanes((Array.isArray(snapshot.notes) ? snapshot.notes : [])
            .map((item) => (isRecord(item) ? normalizeNote(item as Partial<ChartNote>, nextSettings) : null))
            .filter((item: ChartNote | null): item is ChartNote => item !== null), nextSettings.habahiro === true);

          const seenNoteIds = new Set<string>();
          const dedupedNotes = normalizedNotes.map((note) => {
            const id = typeof note.id === "string" && note.id.length > 0 ? note.id : createId();
            if (seenNoteIds.has(id)) {
              return { ...note, id: createId() };
            }
            seenNoteIds.add(id);
            return note;
          });
          const nextNotes = sortNotes(dedupedNotes);
          const noteIdSet = new Set(nextNotes.map((note: ChartNote) => note.id));

          const rawChains = Array.isArray(snapshot.slideChains) ? snapshot.slideChains : [];
          const nextSlideChains = rawChains
            .map((item) => {
              if (!isRecord(item)) {
                return null;
              }
              const noteIds = Array.isArray(item.noteIds)
                ? item.noteIds.filter((id): id is string => typeof id === "string" && noteIdSet.has(id))
                : [];
              if (noteIds.length < 2) {
                return null;
              }
              const chainId =
                typeof item.id === "string" && item.id.trim().length > 0 ? item.id : `slide-${createId()}`;
              return {
                id: chainId,
                noteIds,
                timingGroup: normalizeTimingGroup(item.timingGroup, GLOBAL_TIMING_GROUP_ID),
              } as SlideChain;
            })
            .filter((item: SlideChain | null): item is SlideChain => item !== null);

          let resolvedBaseBpm = normalizeBaseBpmForWrite(nextMetadataBase.bpm, metadata.bpm) ?? metadata.bpm;
          const rawBpmEvents = Array.isArray(snapshot.bpmEvents) ? snapshot.bpmEvents : [];
          const normalizedBpmEvents: ChartBpmEvent[] = [];
          for (const rawItem of rawBpmEvents) {
            if (!isRecord(rawItem)) {
              continue;
            }
            const normalized = normalizeBpmEvent(
              rawItem as Partial<ChartBpmEvent>,
              nextBeatDivision,
              resolvedBaseBpm,
            );
            if (!normalized) {
              continue;
            }
            if (approxEq(normalized.beat, 0)) {
              const baseBpm = normalizeBaseBpmForWrite(normalized.bpm, resolvedBaseBpm);
              if (baseBpm === null) {
                ignoredBaseBpmCount += 1;
                continue;
              }
              resolvedBaseBpm = baseBpm;
              continue;
            }
            const eventBpm = normalizeEventBpmForWrite(normalized.bpm, resolvedBaseBpm);
            if (eventBpm === null) {
              ignoredEventZeroCount += 1;
              continue;
            }
            normalizedBpmEvents.push({
              ...normalized,
              bpm: eventBpm,
            });
          }
          const nextMetadata = normalizeMetadata({
            ...nextMetadataBase,
            bpm: resolvedBaseBpm,
          });
          const sortedNormalizedBpmEvents = sortBpmEvents(normalizedBpmEvents);
          if (isLastBeatOrderedBpmNegative(nextMetadata.bpm, sortedNormalizedBpmEvents)) {
            throw new SessionDataError(new UserFacingError("缓存中的谱面末尾 BPM 为负数"));
          }

          const rawSvEvents = Array.isArray(snapshot.svEvents) ? snapshot.svEvents : [];
          const dedupedSvByGroupBeat = new Map<string, ChartSvEvent>();
          for (const rawItem of rawSvEvents) {
            if (!isRecord(rawItem)) {
              continue;
            }
            const normalized = normalizeSvEvent(
              {
                ...(rawItem as Partial<ChartSvEvent>),
                timingGroup: normalizeTimingGroup(rawItem.timingGroup, GLOBAL_TIMING_GROUP_ID),
              },
              nextBeatDivision,
              1,
            );
            if (!normalized) {
              continue;
            }
            const key = `${normalized.timingGroup}|${normalized.beat.toFixed(6)}`;
            dedupedSvByGroupBeat.set(key, normalized);
          }
          const sortedNormalizedSvEvents = sortSvEvents(Array.from(dedupedSvByGroupBeat.values()));
          const restoredTimingGroups = isRecord(snapshot.timingGroups)
            ? ensureTimingGroups(snapshot.timingGroups)
            : buildTimingGroupsFromSvEvents(sortedNormalizedSvEvents);

          const restoredNotes = nextSettings.habahiro === true
            ? applyHabahiroLongWidths(nextNotes, nextSlideChains)
            : nextNotes;

          const restoredAudioDuration = Number(snapshot.audioDurationSec);
          const safeAudioDuration =
            Number.isFinite(restoredAudioDuration) && restoredAudioDuration > 0
              ? Number(restoredAudioDuration.toFixed(6))
              : 0;

          const restoredAudioFileName =
            normalizeOptionalText(loadedChart.audioFileName) ?? normalizeOptionalText(snapshot.audioFileName) ?? "";

          let restoredMedia = parseChartMediaResources(loadedChart.resourceRefs);
          const loadedResourceSchema = Number(loadedChart.resourceRefsSchemaVersion);
          const hasLegacyMediaRef = restoredMedia !== null && (
            restoredMedia.bgm?.id.startsWith("user/") === true || restoredMedia.bgm?.id.startsWith("bestdori/") === true ||
            restoredMedia.cover?.id.startsWith("user/") === true || restoredMedia.cover?.id.startsWith("bestdori/") === true ||
            restoredMedia.mv?.id.startsWith("user/") === true || restoredMedia.mv?.id.startsWith("bestdori/") === true ||
            restoredMedia.illustBackground?.id.startsWith("user/") === true
          );
          if (restoredMedia !== null && (loadedResourceSchema !== 5 || hasLegacyMediaRef)) {
            const adopted = await resourceManager.adoptLegacyChartMedia(restoredMedia);
            if (adopted.status === "rejected") {
              throw new Error(`${adopted.failure.capability}: ${adopted.failure.boundary}`);
            }
            restoredMedia = adopted.value.media;
            migratedLegacyMediaRefsRef.current = adopted.value.migratedActiveRefs;
          }
          if (restoredMedia === null) {
            let bgm: ResourceRef | null = null;
            let cover: ResourceRef | null = null;
            let mv: ResourceRef | null = null;
            if (loadedAudioBase64) {
              const imported = await resourceManager.importWorkspaceMedia({
                purpose: "bgm",
                fileName: restoredAudioFileName || "legacy-audio.bin",
                mediaType: loadedAudioMimeType,
                bytes: decodeBase64(loadedAudioBase64),
              });
              if (imported.status === "rejected") throw new Error(`${imported.failure.capability}: ${imported.failure.boundary}`);
              bgm = imported.value.ref;
            }
            const rawMetadata: Record<string, unknown> = isRecord(snapshot.metadata)
              ? snapshot.metadata as Record<string, unknown>
              : {};
            const restoredCoverParsed = parseDataUrl(
              loadedCoverDataUrl ?? normalizeOptionalText(rawMetadata.coverDataUrl),
            );
            if (restoredCoverParsed !== null) {
              const imported = await resourceManager.importWorkspaceMedia({
                purpose: "cover",
                fileName: "legacy-cover.bin",
                mediaType: restoredCoverParsed.mimeType,
                bytes: decodeBase64(restoredCoverParsed.base64Data),
              });
              if (imported.status === "rejected") throw new Error(`${imported.failure.capability}: ${imported.failure.boundary}`);
              cover = imported.value.ref;
            }
            const restoredMvParsed = parseDataUrl(
              loadedMvDataUrl ?? normalizeOptionalText(rawMetadata.mvDataUrl),
            );
            if (restoredMvParsed !== null) {
              const imported = await resourceManager.importWorkspaceMedia({
                purpose: "mv",
                fileName: normalizeOptionalText(loadedChart.mvFileName) ?? "legacy-mv.bin",
                mediaType: restoredMvParsed.mimeType,
                bytes: decodeBase64(restoredMvParsed.base64Data),
              });
              if (imported.status === "rejected") throw new Error(`${imported.failure.capability}: ${imported.failure.boundary}`);
              mv = imported.value.ref;
            }
            restoredMedia = Object.freeze({ bgm, cover, mv, illustBackground: null });
          }
          const reconciled = await resourceManager.reconcileCurrentChartMedia(restoredMedia);
          if (reconciled.status === "rejected") {
            throw new Error(`${reconciled.failure.capability}: ${reconciled.failure.boundary}`);
          }
          setSettings(nextSettings);
          setMetadata(nextMetadata);
          // Timing groups are #0 (global) and #1, #2, …; caches from before that scheme are renumbered.
          const numbered = renumberTimingGroups({
            notes: restoredNotes, slideChains: nextSlideChains, timingGroups: restoredTimingGroups,
          });
          setNotes(numbered.notes);
          setSlideChains(numbered.slideChains);
          setBpmEvents(sortedNormalizedBpmEvents);
          setTimingGroups(numbered.timingGroups);
          setAudioDurationSec(safeAudioDuration);
          setAudioFileName(restoredAudioFileName);
          setChartMediaResources(restoredMedia);

          restoredChart = true;
          }
        }

        if (restoredChart) {
          clearSelection();
          const ignoredMessages = [
            ignoredBaseBpmCount > 0 ? `基础 BPM ${ignoredBaseBpmCount} 处` : "",
            ignoredEventZeroCount > 0 ? `BPM=0 事件 ${ignoredEventZeroCount} 条` : "",
          ].filter((message) => message.length > 0);
          if (ignoredMessages.length > 0) {
            showDialog(`已恢复上次的编辑内容，并自动清理了异常 BPM（${ignoredMessages.join("、")}）。`);
          }
        }
        if (settingsNotice !== null) showDialog(settingsNotice);
      } catch (error) {
        // Only unreadable data is worth giving the cache up for; the cache file failing to load, its media failing,
        // or a cause not known to be the data may pass on a retry, so those offer only 重试.
        const unreadable = error instanceof SessionDataError;
        const cause = unreadable ? error.reason : error;
        const reason = userFacingReason(cause);
        if (reason === null) appLog("error", "session.restore-failed", { error: cause, unreadable });
        blockedRestoreProjectIdRef.current = project.projectId;
        const detail = reason === null ? "" : `：${reason.replace(/。$/, "")}\n`;
        // With newProject the start offers 确定 as well (StartupShell): the cache moves into a backup and a new project begins.
        if (!cancelled) setStartupRestoreError(unreadable
          ? { message: `无法恢复上次的编辑内容${detail || "，"}是否新建工程？（原工程会自动备份）`, newProject: true }
          : { message: reason === null ? "暂时无法恢复上次的编辑内容，请重试。" : `无法恢复上次的编辑内容${detail}请重试。`,
            newProject: false });
      } finally {
        if (!cancelled) {
          await applyBestdoriSkinSelection(initialSkinSelection);
          if (cancelled) return;
          setDidRestoreAttemptFinish(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!didRestoreAttemptFinish || playSessionActive || blockedRestoreProjectIdRef.current === project.projectId) {
      return;
    }

    const timer = window.setTimeout(() => {
      saveQueueRef.current = saveQueueRef.current.then(async () => {
        try {
          if (latestProjectRef.current !== project) return;
          const fingerprint = canonicalJson(project);
          if (lastSavedChartFingerprintRef.current === fingerprint) return;
          const captured = await captureChartProject(resourceManager, project);
          if (latestProjectRef.current !== project) return;
          await invoke("save_editor_chart_cache", { chartJson: canonicalJson(captured) });
          if (latestProjectRef.current !== project) return;
          const reconciled = await resourceManager.reconcileCurrentChartMedia(chartMediaResources);
          if (reconciled.status === "rejected") {
            const unavailable = unavailableWorkspaceMediaIds(reconciled.failure);
            if (unavailable === null) throw new Error(`${reconciled.failure.capability}: ${reconciled.failure.boundary}`);
            // The chart itself is saved; what failed is media whose stored file is gone, and uploading it again
            // restores it. One notice per set of lost media. The fingerprint stays unset, so the next change
            // (that upload included) reconciles again.
            const names = [...new Set(unavailable.map(id =>
              MEDIA_NAMES.find(([role]) => chartMediaResources[role]?.id === id)?.[1] ?? "媒体"))];
            const key = [...unavailable].sort().join(",");
            if (reportedUnavailableMediaRef.current !== key) {
              reportedUnavailableMediaRef.current = key;
              showDialog(`${names.join("、")}文件已丢失或损坏，请在编辑信息中重新上传。`, "error");
            }
            return;
          }
          reportedUnavailableMediaRef.current = null;
          if (!legacyMediaFinalizedRef.current) {
            const finalized = await resourceManager.finalizeLegacyMediaMigration(
              migratedLegacyMediaRefsRef.current,
            );
            if (finalized.status === "rejected") {
              throw new Error(`${finalized.failure.capability}: ${finalized.failure.boundary}`);
            }
            legacyMediaFinalizedRef.current = true;
            migratedLegacyMediaRefsRef.current = Object.freeze([]);
            if (!finalized.value.completed) {
              showDialog(`有 ${finalized.value.blockedCount} 项旧版媒体未能自动迁移，原文件已保留。`);
            }
          }
          lastSavedChartFingerprintRef.current = fingerprint;
        } catch (error) {
          appLog("error", "editor.autosave.chart-failed", { error });
          showDialog("自动保存失败，请检查存储空间后重试。", "error");
        }
      });
    }, SESSION_AUTOSAVE_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    project,
    playSessionActive,
    audioDurationSec,
    audioFileName,
    bpmEvents,
    chartMediaResources,
    timingGroups,
    didRestoreAttemptFinish,
    metadata,
    notes,
    showDialog,
    settings,
    slideChains,
  ]);

  useEffect(() => {
    if (!didRestoreAttemptFinish) {
      return;
    }

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const normalizedUploadCommunityPostContent = normalizeOptionalText(uploadCommunityPostContent) ?? "";
          const normalizedUploadCommunityPostTags = (Array.isArray(uploadCommunityPostTags) ? uploadCommunityPostTags : [])
            .map((item) => {
              if (!isRecord(item)) {
                return null;
              }
              const type = normalizeOptionalText(item.type);
              const data = normalizeOptionalText(item.data);
              if (!type || !data) {
                return null;
              }
              return { type, data } as BestdoriPostTag;
            })
            .filter((item: BestdoriPostTag | null): item is BestdoriPostTag => item !== null);
          const normalizedSkinSelection = normalizeSkinSelection(unloadedSavedSkinSelection ?? skinSelection);

          const settingsCore: Omit<SettingsSnapshotV1, "savedAt"> = {
            schemaVersion: SETTINGS_SCHEMA_VERSION,
            appOptionSettings,
            windowPresetId,
            playbackWindowPresetId,
            playbackFps,
            playbackMvMode,
            playbackMvAlphaPercent,
            playbackAllPerfectStatusDisplayMode,
            playbackLinePositionPercent,
            playbackFollowEnabled: isPlaybackFollowEnabled,
            editorVerticalZoom,
            uploadCommunityPostContent: normalizedUploadCommunityPostContent,
            uploadCommunityPostTags: normalizedUploadCommunityPostTags,
            skinSelection: normalizedSkinSelection,
            ...(cardSelectionPreferences?.displayCardId ? { displayCardId: cardSelectionPreferences.displayCardId } : {}),
            ...(cardSelectionPreferences?.lightBackgroundCardId ? { lightBackgroundCardId: cardSelectionPreferences.lightBackgroundCardId } : {}),
          };

          const fingerprint = JSON.stringify(settingsCore);
          if (lastSavedSettingsFingerprintRef.current === fingerprint) {
            return;
          }

          const settingsJson = JSON.stringify({
            ...settingsCore,
            savedAt: new Date().toISOString(),
          });
          await saveEditorSettingsCache(settingsJson);
          lastSavedSettingsFingerprintRef.current = fingerprint;
        } catch (error) {
          appLog("error", "editor.autosave.settings-failed", { error });
          showDialog("设置保存失败，请检查存储空间后重试。", "error");
        }
      })();
    }, SESSION_AUTOSAVE_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    didRestoreAttemptFinish,
    appOptionSettings,
    windowPresetId,
    playbackWindowPresetId,
    playbackFps,
    playbackMvMode,
    playbackMvAlphaPercent,
    playbackAllPerfectStatusDisplayMode,
    playbackLinePositionPercent,
    isPlaybackFollowEnabled,
    editorVerticalZoom,
    uploadCommunityPostContent,
    uploadCommunityPostTags,
    skinSelection,
    cardSelectionPreferences,
    unloadedSavedSkinSelection,
    normalizeSkinSelection,
    showDialog,
  ]);
  return didRestoreAttemptFinish;
}

