import { encodeStageFile, decodeStageFile } from "../../project/stageCommandFile";
import type { ProjectStageCommand } from "../../project/chartProject";
import { describeJsonItem } from "../../chart/conversion";
import { isRecord } from "../../isRecord";
import { availableOfficialMedia } from "../../services/officialMusicSources";
import { getOfficialMusicLibrary, officialSongIsFullLength, readOfficialMedia, resolveOfficialSongFullLength, type OfficialDifficulty } from "../../services/officialMusicLibrary";
import { isMobileRuntime, saveFileToDevice } from "../mobileRuntime";
import { TEST_SERVER_DEFAULT_LIFETIME } from "../../components/ExportJsonModal";

import { detectUserMediaType } from "../../resources/userMediaFormat";
import { ChartProjectionError, projectGarupaChart } from "../../project/projectChartAdapter";
import { UserFacingError, describeFailure, failureText, userFacingReason } from "../../services/userFacingError";
import { ResourceFailureError } from "../../resources/contracts";
import { appLog, startOperation } from "../../logging/applicationLogger";
import { loggedInvoke as invoke } from "../../logging/applicationLogger";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  GLOBAL_TIMING_GROUP_ID,
  type ChartBpmEvent,
  type ChartMetadata,
  type ChartSettings,
  type ChartNote,
  type ChartSvEvent,
  normalizeNoteTimingGroup,
  type NoteType,
  isDirectionalNoteType,
  renumberTimingGroups,
} from "../../chartCore";
import { DEFAULT_SKIN_SELECTION, type SkinSelection } from "../../skinLoader";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { resolveBestdoriSkinPackageRef } from "../../resources/originalSkinResourceRef";
import {
  bestdoriNoteskinSampleNativeId,
  createBestdoriNetworkMediaDescriptor,
} from "../../resources/providers/bestdoriCatalogProvider";
import type { BestdoriAssetFamily, BestdoriAssetServer } from "../../services/bestdori/api";
import { buildBestdoriSkinCatalogOptionsFromDescriptors } from "../../services/bestdori/catalog";
import {
  decodeAppliedSkinResources,
  type AppliedSkinResources,
} from "../../skin/resourceSkinDecoder";
import {
  convertBestdoriV2ToGarupaChartJson,
  convertBmsToGarupaChartJson,
  parseStageCommandBms,
  convertGarupaChartJsonToBestdoriV2,
  GARUPA_HEADER_HABAHIRO,
  GARUPA_SYSTEM_LANE_CHANGE,
  invalidLongDirectionalTail,
  type GarupaChartJson,
  type GarupaChartJsonDirection,
} from "../../chart";
import {
  isChartUsingExGarupa,
  isChartUsingHabahiro,
  isChartUsingSpRhythm,
  regressChartWithoutExGarupa,
  regressChartWithoutHabahiro,
  regressChartWithoutSpRhythm,
  type ChartStateLike,
} from "../modeChartRegression";
import { applyHabahiroLongWidths } from "../habahiroLongWidth";
import {
  fetchBestdoriCommunityPostDetails, isBestdoriChartPost, communitySongMediaHostScope, fetchBestdoriFileBlob,
  fetchTestServerChart, fetchTestServerMedia,
  fetchBestdoriOfficialChartImportPayload,
  resolveBestdoriCommunitySongResourceUrls,
  type BestdoriPostTag,
} from "../../services/bestdori/api";
import {
  uploadNotGarupaLevelFlow,
  NOTGARUPA_AUTHOR_REQUIRED,
  publishBestdoriCommunityChartFlow,
  uploadSonolusLevelFlow,
} from "../../services/bestdori/resourceFlows";
import { isTauriRuntimeEnvironment } from "../../services/bestdori/transport";

type ParsedJsonNote = {
  note: ChartNote;
  key: string;
};

type ShiftedBpmItem = {
  beat: number;
  value: number;
  sourceIndex: number;
};

type ShiftedSvItem = {
  beat: number;
  value: number;
  timingGroup: string;
  sourceIndex: number;
};

type AppliedGarupaChartJsonSummary = {
  visibleNoteCount: number;
  beatOffset: number;
  regressedExGarupa: boolean;
  regressedSpRhythm: boolean;
  regressedHabahiro: boolean;
  /** Holds whose tail width differed from the head and now follows it. */
  normalizedHoldWidths: number;
  /** Holds whose Directional tail the original cannot end on, now ending in a normal tail. */
  demotedOffCenterLongTails: number;
};

type ImportJsonModalLevel = "chart" | "bestdori-v2";
type OfficialChartDifficulty = "EASY" | "NORMAL" | "HARD" | "EXPERT" | "SPECIAL";
const OFFICIAL_CHART_DIFFICULTY_TO_API: Readonly<Record<OfficialChartDifficulty, "easy" | "normal" | "hard" | "expert" | "special">> = {
  EASY: "easy",
  NORMAL: "normal",
  HARD: "hard",
  EXPERT: "expert",
  SPECIAL: "special",
};
const COMMUNITY_POST_DIFF_TO_METADATA_DIFFICULTY: Readonly<Record<number, ChartMetadata["difficulty"]>> = {
  0: "EASY",
  1: "NORMAL",
  2: "HARD",
  3: "EXPERT",
  4: "SPECIAL",
};
type DownloadProgressPresentation = "panel" | { progress(ratio: number): void };

/** The network indicator while an operation runs; blocking also locks input. */
type DownloadProgressUiState = {
  visible: boolean;
  blocking: boolean;
};

function requireSkinPackageRef(
  server: BestdoriAssetServer,
  family: BestdoriAssetFamily,
  nativeId: string,
) {
  const reference = resolveBestdoriSkinPackageRef(server, family, nativeId);
  if (reference.status === "rejected") {
    throw new ResourceFailureError(reference.failure);
  }
  return reference.value;
}

/** The chart's code for editing: one item a line (an array's items; anything else as it is). */
function formatChartCode(jsonText: string): string {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return Array.isArray(parsed) ? `[\n${parsed.map(item => JSON.stringify(item)).join(",\n")}\n]` : jsonText;
  } catch {
    return jsonText;
  }
}

export function useEditorIoAndShortcuts(params: any) {
  const {
    project,
    onNewProject, editStageCommands, stageEditor,
    metadata,
    settings,
    appOptionSettings,
    chartMediaResources,
    setChartMediaResources,
    chartMediaLease,
    sortBpmEvents,
    sortSvEvents,
    sortNotes,
    clearSelection,
    showDialog,
    setNotes,
    setSlideChains,
    setSettings,
    setMetadata,
    setBpmEvents,
    setTimingGroups,
    setSvEvents,
    setSingleSelectedNote,
    normalizeBaseBpmForWrite,
    normalizeEventBpmForWrite,
    normalizeTimingGroup,
    normalizeSvEvent,
    isLastBeatOrderedBpmNegative,
    applyBestdoriSkinSelectionRef,
    setAudioDurationSec,
    setAudioFileName,
    audioFileName,
    jsonImportRef,
    bestdoriV2ImportRef,
    sanitizeFileName,
    setIsAppSettingsOpen,
    WINDOW_SIZE_PRESETS,
    LogicalSize,
    getCurrentWindow,
    normalizeSkinSelection,
    skinApplySeqRef,
    setSkinAssets,
    setAppliedSkinResources,
    setIsSkinApplying,
    setSkinSelection,
    setUnloadedSavedSkinSelection,
    approxEq,
    selectedNoteIds,
    selectedSegmentKeys,
    deleteSelectedNotes,
    NOTE_TYPES,
    setTool,
    setIsToolArmed,
    undoLastOperation,
    redoLastOperation,
    copyCurrentSelectionByShortcut,
    pasteAtMousePositionByShortcut,
  } = params;

  const resourceManager = useApplicationResourceManager();
  const appliedSkinResourcesRef = useRef<AppliedSkinResources | null>(null);
  const materializeBestdoriMediaInWorkspace = async (input: Parameters<typeof createBestdoriNetworkMediaDescriptor>[0]) => {
    const descriptor = createBestdoriNetworkMediaDescriptor(input);
    if (descriptor.status === "rejected") throw new ResourceFailureError(descriptor.failure);
    const materialized = await resourceManager.materializeNetworkMediaInWorkspace(descriptor.value, input.purpose);
    if (materialized.status === "rejected") throw new ResourceFailureError(materialized.failure);
    return materialized.value.ref;
  };

  useEffect(() => () => {
    const applied = appliedSkinResourcesRef.current;
    appliedSkinResourcesRef.current = null;
    if (applied !== null) void applied.dispose();
  }, []);

  /** A chart JSON field label ("item[3].beat") as its item and field name, for validation messages. */
  const describeJsonField = (label: string): string => {
    const field = /\.(\w+)$/.exec(label)?.[1];
    return field === undefined ? describeJsonItem(label) : `${describeJsonItem(label)}的「${field}」`;
  };

  const parseFiniteNumber = (value: unknown, label: string): number => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      throw new UserFacingError(`${describeJsonField(label)}必须是有效数字。`);
    }
    return numeric;
  };

  const parseIntegerNumber = (value: unknown, label: string): number => {
    const numeric = parseFiniteNumber(value, label);
    if (!Number.isInteger(numeric)) {
      throw new UserFacingError(`${describeJsonField(label)}必须是整数。`);
    }
    return numeric;
  };

  const parsePositiveIntegerNumber = (value: unknown, label: string): number => {
    const numeric = parseIntegerNumber(value, label);
    if (numeric < 1) {
      throw new UserFacingError(`${describeJsonField(label)}必须大于等于 1。`);
    }
    return numeric;
  };

  const parseLaneNumber = (value: unknown, label: string): number => {
    return Number(parseFiniteNumber(value, label).toFixed(6));
  };

  const parseBeatNumber = (value: unknown, label: string): number => {
    return Number(parseFiniteNumber(value, label).toFixed(6));
  };

  const parseTimingGroupId = (value: unknown, _label: string, fallback = GLOBAL_TIMING_GROUP_ID): string => {
    if (value === undefined) {
      return fallback;
    }
    return normalizeTimingGroup(value, fallback);
  };

  const shiftAndClampBeat = (beat: number, offset: number): number => {
    const shifted = Number((beat - offset).toFixed(6));
    return shifted < 0 ? 0 : shifted;
  };

  const buildJsonNoteKey = (
    type: "Single" | "Flick" | "Skill" | "Hidden" | "Directional",
    beat: number,
    lane: number,
    width?: number,
    direction?: GarupaChartJsonDirection,
    timingGroup = GLOBAL_TIMING_GROUP_ID,
  ): string => {
    const normalizedBeat = Number(beat.toFixed(6));
    if (type === "Directional") {
      return `${type}|${normalizedBeat}|${lane}|${width ?? 1}|${direction ?? "Left"}|${timingGroup}`;
    }
    return `${type}|${normalizedBeat}|${lane}|${width ?? 1}|${timingGroup}`;
  };

  const parseJsonNoteRecord = (
    source: Record<string, unknown>,
    label: string,
    allowHidden: boolean,
    fallbackTimingGroup = GLOBAL_TIMING_GROUP_ID,
  ): ParsedJsonNote => {
    const rawType = source.type;
    if (typeof rawType !== "string") {
      throw new UserFacingError(`${describeJsonItem(label)}缺少音符类型（type）。`);
    }

    if (rawType === "Directional") {
      const beat = parseBeatNumber(source.beat, `${label}.beat`);
      const lane = parseLaneNumber(source.lane, `${label}.lane`);
      const width = parsePositiveIntegerNumber(source.width, `${label}.width`);
      const timingGroup = parseTimingGroupId(source.timingGroup, `${label}.timingGroup`, fallbackTimingGroup);
      const rawDirection = source.direction;
      if (rawDirection !== "Left" && rawDirection !== "Right") {
        throw new UserFacingError(`${describeJsonItem(label)}的方向（direction）必须为 Left 或 Right。`);
      }

      return {
        note: {
          id: `import-${label}`,
          type: rawDirection === "Left" ? "directional_flick_left" : "directional_flick_right",
          beat,
          lane,
          width,
          timingGroup: normalizeNoteTimingGroup(timingGroup),
        },
        key: buildJsonNoteKey("Directional", beat, lane, width, rawDirection, timingGroup),
      };
    }

    if (rawType === "Hidden" && !allowHidden) {
      throw new UserFacingError(`${describeJsonItem(label)}有误：隐藏节点（Hidden）只能放在滑条连接中。`);
    }

    if (rawType !== "Single" && rawType !== "Flick" && rawType !== "Skill" && rawType !== "Hidden") {
      throw new UserFacingError(`${describeJsonItem(label)}的音符类型不受支持：${String(rawType)}。`);
    }

    const beat = parseBeatNumber(source.beat, `${label}.beat`);
    const lane = parseLaneNumber(source.lane, `${label}.lane`);
    const timingGroup = parseTimingGroupId(source.timingGroup, `${label}.timingGroup`, fallbackTimingGroup);
    const width = source.width === undefined
      ? 1
      : parsePositiveIntegerNumber(source.width, `${label}.width`);

    const internalType: NoteType =
      rawType === "Single"
        ? "single"
        : rawType === "Flick"
          ? "flick"
          : rawType === "Skill"
            ? "skill"
            : "hidden";

    return {
      note: {
        id: `import-${label}`,
        type: internalType,
          beat,
          lane,
          width,
          timingGroup: normalizeNoteTimingGroup(timingGroup),
        },
      key: buildJsonNoteKey(rawType, beat, lane, width, undefined, timingGroup),
    };
  };

  // A chart that cannot be projected stays editable; export and upload explain why and stop. Projected when one
  // of them asks, once per chart: projecting on every edit cost a full pass over the chart that nothing read.
  const projectionCache = useRef<{ chart: unknown; metadata: unknown; json: GarupaChartJson; error: string | null } | null>(null);
  const currentProjection = (): { json: GarupaChartJson; error: string | null } => {
    const cached = projectionCache.current;
    if (cached && cached.chart === project.chart && cached.metadata === project.metadata) return cached;
    let json: GarupaChartJson = [], error: string | null = null;
    try { json = projectGarupaChart(project); } catch (failure) {
      if (!(failure instanceof ChartProjectionError)) throw failure;
      error = failure.message;
    }
    const next = { chart: project.chart, metadata: project.metadata, json, error };
    projectionCache.current = next;
    return next;
  };
  const rejectUnprojectableChart = (): boolean => {
    const { error } = currentProjection();
    if (error === null) return false;
    showDialog(error, "error");
    return true;
  };
  const [isImportJsonModalOpen, setIsImportJsonModalOpen] = useState(false);
  const [importJsonModalLevel, setImportJsonModalLevel] = useState<ImportJsonModalLevel>("chart");
  const editingCurrentChart = useRef(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [importOfficialChartId, setImportOfficialChartId] = useState("");
  const [importOfficialChartDifficulty, setImportOfficialChartDifficulty] = useState<OfficialChartDifficulty>("EASY");
  const [importCommunityPostId, setImportCommunityPostId] = useState("");
  const [uploadCommunityPostContent, setUploadCommunityPostContent] = useState("");
  // 谱面作者 of an upload to NotGarupa: the Bestdori account's nickname by default (the layout fills it in on sign-in
  // and clears it on sign-out or expiry); an upload needs one.
  const [uploadChartAuthor, setUploadChartAuthor] = useState("");
  const [uploadCommunityPostTags, setUploadCommunityPostTags] = useState<BestdoriPostTag[]>([]);
  const [uploadTestLifetime, setUploadTestLifetime] = useState<number>(TEST_SERVER_DEFAULT_LIFETIME);
  const [uploadTestHidden, setUploadTestHidden] = useState(false);
  const [importJsonSelectedPath, setImportJsonSelectedPath] = useState("");
  const [importBestdoriV2SelectedPath, setImportBestdoriV2SelectedPath] = useState("");
  const [isExportJsonModalOpen, setIsExportJsonModalOpen] = useState(false);
  const [isExportJsonSaving, setIsExportJsonSaving] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressUiState>({ visible: false, blocking: false });
  const currentDownloadOperationIdRef = useRef<string | null>(null);
  const externalDownloadProgressIdRef = useRef<string | null>(null);
  const externalDownloadProgressRef = useRef<((ratio: number) => void) | null>(null);
  const downloadProgressHideTimerRef = useRef<number | null>(null);

  const clearDownloadProgressHideTimer = () => {
    if (downloadProgressHideTimerRef.current !== null) {
      window.clearTimeout(downloadProgressHideTimerRef.current);
      downloadProgressHideTimerRef.current = null;
    }
  };

  const hideDownloadProgress = (delayMs = 0) => {
    clearDownloadProgressHideTimer();
    if (delayMs <= 0) {
      setDownloadProgress((previous) =>
        previous.visible
          ? { visible: false, blocking: false }
          : previous,
      );
      return;
    }
    downloadProgressHideTimerRef.current = window.setTimeout(() => {
      setDownloadProgress({ visible: false, blocking: false });
      downloadProgressHideTimerRef.current = null;
    }, delayMs);
  };

  const startDownloadProgress = (operationId: string, presentation: DownloadProgressPresentation = "panel") => {
    clearDownloadProgressHideTimer();
    currentDownloadOperationIdRef.current = operationId;
    externalDownloadProgressIdRef.current = presentation !== "panel" ? operationId : null;
    externalDownloadProgressRef.current = presentation !== "panel" ? presentation.progress : null;
    if (presentation !== "panel") { hideDownloadProgress(); presentation.progress(0); return; }
    setDownloadProgress({ visible: true, blocking: true });
  };

  const completeDownloadProgress = (delayMs = 420) => {
    if (currentDownloadOperationIdRef.current !== null &&
      externalDownloadProgressIdRef.current === currentDownloadOperationIdRef.current) {
      return; // The caller completes/releases its indicator after the operation result.
    }
    setDownloadProgress({ visible: true, blocking: false });
    hideDownloadProgress(delayMs);
  };

  useEffect(() => () => {
    clearDownloadProgressHideTimer();
    currentDownloadOperationIdRef.current = null;
  }, []);

  useEffect(() => {
    if (!downloadProgress.visible || !downloadProgress.blocking) {
      return;
    }

    const blockKeyboard = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("keydown", blockKeyboard, true);
    window.addEventListener("keypress", blockKeyboard, true);
    window.addEventListener("keyup", blockKeyboard, true);

    return () => {
      window.removeEventListener("keydown", blockKeyboard, true);
      window.removeEventListener("keypress", blockKeyboard, true);
      window.removeEventListener("keyup", blockKeyboard, true);
    };
  }, [downloadProgress.blocking, downloadProgress.visible]);

  const executeClearAllNotes = useCallback(() => {
    setNotes([]);
    setSlideChains([]);
    setSvEvents([]);
    clearSelection();
  }, [clearSelection, setNotes, setSlideChains, showDialog, setSvEvents]);

  const confirmClearAllNotes = useCallback(() => {
    showDialog("确定清空全部音符和变速事件吗？", "warning", { onConfirm: executeClearAllNotes });
  }, [executeClearAllNotes, showDialog]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTypingTarget =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;

      if (isTypingTarget || document.querySelector(".modal-transition-mask")) {
        return;
      }

      const primaryModifier = event.ctrlKey || event.metaKey;

      if (primaryModifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (typeof undoLastOperation === "function") {
          undoLastOperation();
        }
        return;
      }

      if (
        primaryModifier &&
        !event.altKey &&
        (
          (!event.shiftKey && event.key.toLowerCase() === "y")
          || (event.shiftKey && event.key.toLowerCase() === "z")
        )
      ) {
        event.preventDefault();
        if (typeof redoLastOperation === "function") {
          redoLastOperation();
        }
        return;
      }

      if (stageEditor.active) {
        if (event.key === "Delete") { event.preventDefault(); stageEditor.remove(); }
        if (event.key === "Escape" && stageEditor.pasting) stageEditor.paste(null);
        if (primaryModifier && !event.altKey && !event.shiftKey) {
          if (event.key.toLowerCase() === "c") { event.preventDefault(); stageEditor.copy(); }
          if (event.key.toLowerCase() === "v") { event.preventDefault(); stageEditor.paste(stageEditor.pointer.current); }
        }
        return;
      }
      if (
        primaryModifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "c"
      ) {
        event.preventDefault();
        if (typeof copyCurrentSelectionByShortcut === "function") {
          copyCurrentSelectionByShortcut();
        }
        return;
      }

      if (
        primaryModifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "v"
      ) {
        event.preventDefault();
        if (typeof pasteAtMousePositionByShortcut === "function") {
          pasteAtMousePositionByShortcut();
        }
        return;
      }

      if (
        primaryModifier &&
        !event.altKey &&
        event.shiftKey &&
        (event.key === "Delete" || event.key === "Backspace")
      ) {
        event.preventDefault();
        confirmClearAllNotes();
        return;
      }

      if (
        event.key === "Delete" &&
        (selectedNoteIds.length > 0 || selectedSegmentKeys.length > 0)
      ) {
        event.preventDefault();
        deleteSelectedNotes();
        return;
      }

      const keyNumber = Number(event.key);
      if (Number.isInteger(keyNumber) && keyNumber >= 1 && keyNumber <= NOTE_TYPES.length + 1) {
        event.preventDefault();
        if (keyNumber === NOTE_TYPES.length + 1) {
          setTool("bpm");
          setIsToolArmed(true);
          clearSelection();
          return;
        }
        const nextTool = NOTE_TYPES[keyNumber - 1] as NoteType;
        // 基础 mode has no directional flick tools.
        if (isDirectionalNoteType(nextTool) && appOptionSettings.spRhythmNoteEnabled !== true) {
          return;
        }
        setTool(nextTool);
        setIsToolArmed(true);
        clearSelection();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    NOTE_TYPES,
    appOptionSettings.spRhythmNoteEnabled,
    clearSelection,
    confirmClearAllNotes, stageEditor,
    deleteSelectedNotes,
    selectedSegmentKeys,
    selectedNoteIds,
    setIsToolArmed,
    showDialog,
    setTool,
    undoLastOperation,
    redoLastOperation,
    copyCurrentSelectionByShortcut,
    pasteAtMousePositionByShortcut,
  ]);

  const undoLastNote = () => {
    if (typeof undoLastOperation === "function") {
      undoLastOperation();
    }
  };

  const redoLastNote = () => {
    if (typeof redoLastOperation === "function") {
      redoLastOperation();
    }
  };

  const clearAllNotes = () => {
    confirmClearAllNotes();
  };

  const downloadJson = () => {
    if (rejectUnprojectableChart()) return;
    setIsExportJsonModalOpen(true);
  };

  const closeExportJsonModal = () => {
    if (isExportJsonSaving) {
      return;
    }
    setIsExportJsonModalOpen(false);
  };

  const stageFileInput = useRef<HTMLInputElement>(null);
  const currentProject = useRef(project);
  currentProject.current = project;
  const importStageFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const before = project;
    try {
      const commands = decodeStageFile(await file.text());
      if (currentProject.current !== before) throw new UserFacingError("读取期间工程已改动，请重新导入指令谱。");
      editStageCommands(commands);
    } catch (error) {
      showDialog(failureText("指令谱导入失败", error, "editor.stage.import-failed"), "error");
    }
  };

  const saveJsonFile = async (suffix: string, label: string, content: () => string) => {
    if (isExportJsonSaving) return;
    const fileName = `${sanitizeFileName(metadata.title).replace(/\.json$/i, "")}.${suffix}.json`;
    try {
      const jsonText = content();
      if (!isTauriRuntimeEnvironment()) {
        const url = URL.createObjectURL(new Blob([jsonText], { type: "application/json;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        return;
      }
      setIsExportJsonSaving(true);
      const savedPath = isMobileRuntime()
        ? await saveFileToDevice(fileName, "application/json", new TextEncoder().encode(jsonText))
        : await invoke<string | null>("save_chart_json_via_dialog", { defaultFileName: fileName, jsonText });
      if (savedPath) showDialog(`${label}已导出到 ${savedPath.replace(/\\/g, "/")}`);
    } catch (error) {
      showDialog(failureText(`${label}导出失败`, error, `editor.chart.export-${suffix}-failed`), "error");
    } finally {
      setIsExportJsonSaving(false);
    }
  };

  const exportBestdoriV2ToFile = async () => {
    appLog("info", "editor.action", { action: "exportBestdoriV2ToFile" });
    if (rejectUnprojectableChart()) return;
    await saveJsonFile("bestdori", "Bestdori V2 谱面", () => JSON.stringify(convertGarupaChartJsonToBestdoriV2(currentProjection().json)));
  };
  const exportStageFile = async () => {
    const commands = project.chart.stageCommands;
    if (commands) await saveJsonFile("stage", "指令谱", () => encodeStageFile(commands));
  };

  const triggerJsonImport = () => {
    jsonImportRef.current?.click();
  };

  const triggerBestdoriV2Import = () => {
    bestdoriV2ImportRef.current?.click();
  };

  const openImportJsonModal = () => {
    editingCurrentChart.current = true;
    const projection = currentProjection();
    setImportJsonText(formatChartCode(projection.error === null ? JSON.stringify(projection.json) : ""));
    setImportJsonModalLevel("chart");
    setImportCommunityPostId("");
    setImportJsonSelectedPath("");
    setImportBestdoriV2SelectedPath("");
    setIsImportJsonModalOpen(true);
  };

  const closeImportJsonModal = () => {
    setImportJsonModalLevel("chart");
    setImportCommunityPostId("");
    setImportJsonSelectedPath("");
    setImportBestdoriV2SelectedPath("");
    setIsImportJsonModalOpen(false);
  };

  const openImportJsonModalBestdoriV2Level = () => {
    setImportOfficialChartId("");
    setImportOfficialChartDifficulty("EASY");
    setImportCommunityPostId("");
    setImportBestdoriV2SelectedPath("");
    setImportJsonModalLevel("bestdori-v2");
  };

  const applyParsedGarupaChartJson = (
    parsed: unknown, preserveForPlay = false, commands?: readonly ProjectStageCommand[], editCurrent = false,
  ): AppliedGarupaChartJsonSummary => {
    if (!Array.isArray(parsed)) {
      throw new UserFacingError("谱面代码最外层必须是数组（以 [ 开头、] 结尾）。");
    }

    const topLevelParsedNotes: ParsedJsonNote[] = [];
    const slideParsedNotes: ParsedJsonNote[] = [];
    const nextSlideChains: Array<{ id: string; noteIds: string[]; timingGroup?: string }> = [];
    const rawBpmItems: ShiftedBpmItem[] = [];
    const rawSvItems: ShiftedSvItem[] = [];
    let habahiroHeaderCount = 0;
    const rawLaneChangeBeats: number[] = [];

    parsed.forEach((rawItem, itemIndex) => {
      if (!isRecord(rawItem)) {
        throw new UserFacingError(`第 ${itemIndex + 1} 项格式无效，必须是对象。`);
      }

      const itemType = rawItem.type;
      if (typeof itemType !== "string") {
        throw new UserFacingError(`第 ${itemIndex + 1} 项缺少类型（type）。`);
      }

      if (itemType === "BPM") {
        const beat = parseBeatNumber(rawItem.beat, `item[${itemIndex}].beat`);
        const value = Number(parseFiniteNumber(rawItem.value, `item[${itemIndex}].value`).toFixed(6));
        rawBpmItems.push({ beat, value, sourceIndex: itemIndex });
        return;
      }

      if (itemType === "SV") {
        const beat = parseBeatNumber(rawItem.beat, `item[${itemIndex}].beat`);
        const value = Number(parseFiniteNumber(rawItem.value, `item[${itemIndex}].value`).toFixed(6));
        const timingGroup = parseTimingGroupId(rawItem.timingGroup, `item[${itemIndex}].timingGroup`, GLOBAL_TIMING_GROUP_ID);
        rawSvItems.push({ beat, value, timingGroup, sourceIndex: itemIndex });
        return;
      }

      if (itemType === "Slide") {
        const rawConnections = rawItem.connections;
        if (!Array.isArray(rawConnections)) {
          throw new UserFacingError(`第 ${itemIndex + 1} 项滑条的节点列表（connections）必须是数组。`);
        }
        if (rawConnections.length === 0) {
          throw new UserFacingError(`第 ${itemIndex + 1} 项滑条的节点列表（connections）不能为空。`);
        }

        const chainTimingGroup = parseTimingGroupId(rawItem.timingGroup, `item[${itemIndex}].timingGroup`, GLOBAL_TIMING_GROUP_ID);
        const noteIds: string[] = [];
        rawConnections.forEach((rawConnection, connectionIndex) => {
          if (!isRecord(rawConnection)) {
            throw new UserFacingError(`第 ${itemIndex + 1} 项滑条中的第 ${connectionIndex + 1} 个节点格式无效，必须是对象。`);
          }
          const parsedConnection = parseJsonNoteRecord(
            rawConnection,
            `item[${itemIndex}].connections[${connectionIndex}]`,
            true,
            chainTimingGroup,
          );
          parsedConnection.note.timingGroup = normalizeNoteTimingGroup(chainTimingGroup);
          slideParsedNotes.push(parsedConnection);
          noteIds.push(parsedConnection.note.id);
        });

        if (rawItem.long !== undefined && rawItem.long !== true) {
          throw new UserFacingError(`第 ${itemIndex + 1} 项的 long 字段只能为 true。`);
        }
        nextSlideChains.push({
          id: `import-slide-${itemIndex}`,
          noteIds,
          timingGroup: chainTimingGroup,
          ...(rawItem.long === true ? { long: true as const } : {}),
        });
        return;
      }

      if (itemType === "Header") {
        if (rawItem.beat !== undefined || rawItem.data !== GARUPA_HEADER_HABAHIRO) {
          throw new UserFacingError(`第 ${itemIndex + 1} 项的谱面头（Header）仅支持 ${GARUPA_HEADER_HABAHIRO}，且不能包含拍数。`);
        }
        habahiroHeaderCount += 1;
        return;
      }

      if (itemType === "System") {
        if (rawItem.data !== GARUPA_SYSTEM_LANE_CHANGE) {
          throw new UserFacingError(`第 ${itemIndex + 1} 项的系统事件内容无效：${String(rawItem.data)}。`);
        }
        rawLaneChangeBeats.push(parseBeatNumber(rawItem.beat, `item[${itemIndex}].beat`));
        return;
      }

      if (itemType === "Hidden") {
        throw new UserFacingError(`第 ${itemIndex + 1} 项有误：隐藏节点（Hidden）只能放在滑条连接中。`);
      }

      const parsedTopLevel = parseJsonNoteRecord(rawItem, `item[${itemIndex}]`, false);
      topLevelParsedNotes.push(parsedTopLevel);
    });

    if (rawBpmItems.length === 0) {
      throw new UserFacingError("谱面至少需要包含一个 BPM 事件。");
    }
    if (habahiroHeaderCount > 1) {
      throw new UserFacingError(`谱面中最多只能包含一个 ${GARUPA_HEADER_HABAHIRO} 谱面头。`);
    }
    if (rawLaneChangeBeats.length > 0 && habahiroHeaderCount === 0) {
      throw new UserFacingError(`使用变轨事件（${GARUPA_SYSTEM_LANE_CHANGE}）前需要先添加 ${GARUPA_HEADER_HABAHIRO} 谱面头。`);
    }
    const chartHabahiro = habahiroHeaderCount === 1;

    const slideTopLevelConflictKeys = new Set(
      slideParsedNotes
        .filter(({ note }) => note.type !== "hidden")
        .map(({ key }) => key),
    );

    for (const parsedTopLevel of topLevelParsedNotes) {
      if (slideTopLevelConflictKeys.has(parsedTopLevel.key)) {
        throw new UserFacingError(
          "滑条内的节点不能同时重复出现在顶层列表中。",
        );
      }
    }

    let baseBpmIndex = 0;
    for (let index = 1; index < rawBpmItems.length; index += 1) {
      if (rawBpmItems[index].beat < rawBpmItems[baseBpmIndex].beat) {
        baseBpmIndex = index;
      }
    }

    const beatOffset = rawBpmItems[baseBpmIndex].beat;
    const baseBpmSource = rawBpmItems[baseBpmIndex];
    const baseBpm = normalizeBaseBpmForWrite(baseBpmSource.value, metadata.bpm);
    if (baseBpm === null) {
      throw new UserFacingError(
        `第 ${baseBpmSource.sourceIndex + 1} 项作为起始基础 BPM，数值必须大于 0。`,
      );
    }

    for (let index = 0; index < rawBpmItems.length; index += 1) {
      if (index === baseBpmIndex) {
        continue;
      }
      const item = rawBpmItems[index];
      if (normalizeEventBpmForWrite(item.value, baseBpm) === null) {
        throw new UserFacingError(`第 ${item.sourceIndex + 1} 项的 BPM 不能为 0。`);
      }
    }

    const shiftedBpmItems = rawBpmItems.map((item) => ({
      beat: shiftAndClampBeat(item.beat, beatOffset),
      value: item.value,
      sourceIndex: item.sourceIndex,
    }));
    const shiftedSvItems = rawSvItems.map((item) => ({
      beat: shiftAndClampBeat(item.beat, beatOffset),
      value: item.value,
      timingGroup: item.timingGroup,
      sourceIndex: item.sourceIndex,
    }));

    for (const parsedNote of topLevelParsedNotes) {
      parsedNote.note.beat = shiftAndClampBeat(parsedNote.note.beat, beatOffset);
    }
    for (const parsedNote of slideParsedNotes) {
      parsedNote.note.beat = shiftAndClampBeat(parsedNote.note.beat, beatOffset);
    }

    const nextMetadata: ChartMetadata = {
      ...metadata,
      bpm: baseBpm,
    };

    const nextNotes = sortNotes([
      ...topLevelParsedNotes.map(({ note }) => note),
      ...slideParsedNotes.map(({ note }) => note),
    ]);

    const dedupedBpmByBeat = new Map<string, { beat: number; bpm: number }>();
    for (let index = 0; index < shiftedBpmItems.length; index += 1) {
      if (index === baseBpmIndex) {
        continue;
      }
      const item = shiftedBpmItems[index];
      if (approxEq(item.beat, 0)) {
        continue;
      }
      const bpm = normalizeEventBpmForWrite(item.value, baseBpm);
      if (bpm === null) {
        continue;
      }
      dedupedBpmByBeat.set(item.beat.toFixed(6), {
        beat: item.beat,
        bpm,
      });
    }
    const nextBpmEvents = sortBpmEvents(
      Array.from(dedupedBpmByBeat.values()).map((item, index) => ({
        id: `import-bpm-${index}`,
        beat: item.beat,
        bpm: item.bpm,
      } as ChartBpmEvent)),
    );
    if (isLastBeatOrderedBpmNegative(baseBpm, nextBpmEvents)) {
      throw new UserFacingError("末尾 BPM 不能为负数。");
    }

    const dedupedSvByGroupBeat = new Map<string, ChartSvEvent>();
    for (const item of shiftedSvItems) {
      const normalized = normalizeSvEvent(
        {
          id: `import-sv-${item.sourceIndex}`,
          beat: item.beat,
          value: item.value,
          timingGroup: item.timingGroup,
        },
        settings.timeSignatureDenominator,
        1,
      );
      if (!normalized) {
        continue;
      }
      const key = `${normalized.timingGroup}|${normalized.beat.toFixed(6)}`;
      dedupedSvByGroupBeat.set(key, normalized);
    }
    const nextSvEvents = sortSvEvents(Array.from(dedupedSvByGroupBeat.values()));

    const shouldRegressExGarupaOnImport = !preserveForPlay && appOptionSettings.exGarupaEnabled === false;
    const shouldRegressSpRhythmOnImport = !preserveForPlay && appOptionSettings.spRhythmNoteEnabled === false;
    // Wide notes belong to a chart only through its HABAHIRO header.
    const shouldRegressHabahiroOnImport = !preserveForPlay && !chartHabahiro;
    const nextChartState = { notes: nextNotes, slideChains: nextSlideChains, svEvents: nextSvEvents };
    let regressedChartState: ChartStateLike = nextChartState;
    let regressedExGarupa = false;
    let regressedSpRhythm = false;
    let regressedHabahiro = false;
    // Wide notes count here even without a #HABAHIRO header: the Habahiro regression below then makes them single notes
    // on a whole lane, which it does from their place on the grid at their full width.
    if (shouldRegressExGarupaOnImport && isChartUsingExGarupa(regressedChartState, { habahiro: true })) {
      regressedChartState = regressChartWithoutExGarupa(regressedChartState, { habahiro: true });
      regressedExGarupa = true;
    }
    if (shouldRegressSpRhythmOnImport && isChartUsingSpRhythm(regressedChartState)) {
      regressedChartState = regressChartWithoutSpRhythm(regressedChartState);
      regressedSpRhythm = true;
    }
    if (shouldRegressHabahiroOnImport && isChartUsingHabahiro(regressedChartState)) {
      regressedChartState = regressChartWithoutHabahiro(regressedChartState);
      regressedHabahiro = true;
    }
    // Timing groups are #0 (global) and #1, #2, …; other names are renumbered.
    regressedChartState = renumberTimingGroups(regressedChartState);
    const importedSlideChains = regressedChartState.slideChains;
    const importedSvEvents = regressedChartState.svEvents ?? nextSvEvents;
    const widthAdjustedNotes = !preserveForPlay && chartHabahiro
      ? applyHabahiroLongWidths(regressedChartState.notes, importedSlideChains)
      : regressedChartState.notes;
    let normalizedHoldWidths = 0;
    if (widthAdjustedNotes !== regressedChartState.notes) {
      const widthBefore = new Map(regressedChartState.notes.map((note: ChartNote) => [note.id, note.width] as const));
      const widthAfter = new Map(widthAdjustedNotes.map((note: ChartNote) => [note.id, note.width] as const));
      normalizedHoldWidths = importedSlideChains.filter((chain: { noteIds: string[] }) =>
        chain.noteIds.some((id) => widthBefore.get(id) !== widthAfter.get(id))).length;
    }
    // A Long's Directional tail must start on the head's center lane (invalidLongDirectionalTail);
    // otherwise it becomes a normal tail of the head's span.
    let demotedOffCenterLongTails = 0;
    const adjustedById = new Map(widthAdjustedNotes.map((note: ChartNote) => [note.id, note] as const));
    const demotedTails = new Map<string, ChartNote>();
    const asConnection = (note: ChartNote) => ({ beat: note.beat, lane: note.lane, width: note.width ?? 1,
      type: note.type.startsWith("directional_flick") ? "Directional" : note.type === "skill" ? "Skill"
        : note.type === "single" ? "Single" : note.type });
    for (const chain of importedSlideChains as Array<{ noteIds: string[]; long?: true }>) {
      if (chain.long !== true || chain.noteIds.length !== 2) continue;
      const head = adjustedById.get(chain.noteIds[0]!), tail = adjustedById.get(chain.noteIds[1]!);
      if (head === undefined || tail === undefined) continue;
      const reason = invalidLongDirectionalTail({ connections: [asConnection(head), asConnection(tail)] as never });
      if (reason === null) continue;
      demotedOffCenterLongTails += 1;
      demotedTails.set(tail.id, { ...tail, type: "single", lane: head.lane, width: head.width });
    }
    const importedNotes = sortNotes(demotedTails.size === 0 ? widthAdjustedNotes
      : widthAdjustedNotes.map((note: ChartNote) => demotedTails.get(note.id) ?? note));

    if (!editCurrent) onNewProject(preserveForPlay, commands);
    setMetadata(nextMetadata);
    setSettings((current: ChartSettings) => ({
      laneCount: current.laneCount,
      timeSignatureNumerator: current.timeSignatureNumerator,
      timeSignatureDenominator: current.timeSignatureDenominator,
      ...(chartHabahiro ? {
        habahiro: true as const,
        ...(rawLaneChangeBeats.length === 0 ? {} : {
          laneChangeBeats: rawLaneChangeBeats.map((beat) => shiftAndClampBeat(beat, beatOffset)),
        }),
      } : {}),
    }));
    setNotes(importedNotes);
    setSlideChains(importedSlideChains);
    setBpmEvents(nextBpmEvents);
    setSvEvents(importedSvEvents);
    if (regressedChartState.timingGroups && typeof setTimingGroups === "function") {
      setTimingGroups(regressedChartState.timingGroups);
    }
    setSingleSelectedNote(importedNotes.find((note: ChartNote) => note.type !== "hidden")?.id ?? null);

    const visibleNoteCount = importedNotes.reduce(
      (count: number, note: ChartNote) => (note.type === "hidden" ? count : count + 1),
      0,
    );

    return {
      visibleNoteCount,
      beatOffset,
      regressedExGarupa,
      regressedSpRhythm,
      regressedHabahiro,
      normalizedHoldWidths,
      demotedOffCenterLongTails,
    };
  };

  const applyChartImportStatus = (
    label: string,
    summary: AppliedGarupaChartJsonSummary,
    options: { fullLengthUnknown?: boolean; conversionWarnings?: readonly string[] } = {},
  ) => {
    appLog("info", "editor.chart.imported", { source: label, summary, ...options });
    // Everything this import changed or could not determine, shown together once.
    const notices = [
      ...(options.conversionWarnings ?? []).map((warning) => `官方谱面转换提示：${warning}。`),
      options.fullLengthUnknown ? "无法自动判断是否为完整版，可在「编辑信息」中修改。" : "",
      approxEq(summary.beatOffset, 0) ? "" : `首个 BPM 不在第 0 拍（位于第 ${summary.beatOffset} 拍），已整体平移对齐至第 0 拍。`,
      summary.regressedExGarupa ? "当前未启用 ExGarupa：已移除变速与时间组，滑条的特殊节点已改为普通节点，超出 7 轨或未对齐的音符已移到最近轨道（完全重合的已合并）。" : "",
      summary.regressedSpRhythm ? "当前未启用 SP 节奏图示，方向滑键已改为普通滑键。" : "",
      summary.regressedHabahiro ? "谱面未启用宽轨（#HABAHIRO），宽音符（方向滑键除外）已重置为单宽。" : "",
      summary.normalizedHoldWidths > 0 ? `有 ${summary.normalizedHoldWidths} 条长押首尾宽度不一致，已统一为起点宽度。` : "",
      summary.demotedOffCenterLongTails > 0 ? `有 ${summary.demotedOffCenterLongTails} 条长押的方向尾不在中心轨，已改为普通尾。` : "",
    ].filter((message) => message.length > 0);
    if (notices.length > 0) {
      showDialog(notices.map((notice) => `・${notice}`).join("\n"));
    }
  };

  /** JSON.parse with a message the user can act on; the parser's own message (its position) goes to the log. */
  const parseChartJsonText = (text: string, source: "谱面代码" | "谱面文件"): unknown => {
    try {
      return JSON.parse(text);
    } catch (error) {
      appLog("warn", "editor.chart.json-invalid", { source, error });
      throw new UserFacingError(`${source}不是有效的 JSON 格式，请检查括号、引号或逗号。`);
    }
  };

  const applyImportJsonText = () => {
    appLog("info", "editor.action", { action: "applyImportJsonText" });
    try {
      const parsed: unknown = parseChartJsonText(importJsonText, "谱面代码");
      const summary = applyParsedGarupaChartJson(parsed, false, undefined, editingCurrentChart.current);
      applyChartImportStatus("已应用 JSON 文本", summary);
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
    } catch (error) {
      showDialog(failureText("谱面代码导入失败", error, "editor.chart.import-code-failed"), "error");
    }
  };

  const resolveCommunityPostDifficulty = (diff: unknown): ChartMetadata["difficulty"] => {
    const parsedAsNumber = Number(diff);
    if (Number.isInteger(parsedAsNumber) && parsedAsNumber >= 0 && parsedAsNumber <= 4) {
      return COMMUNITY_POST_DIFF_TO_METADATA_DIFFICULTY[parsedAsNumber] ?? "EASY";
    }
    if (typeof diff === "string") {
      const normalized = diff.trim().toUpperCase();
      if (
        normalized === "EASY"
        || normalized === "NORMAL"
        || normalized === "HARD"
        || normalized === "EXPERT"
        || normalized === "SPECIAL"
      ) {
        return normalized;
      }
    }
    return "EASY";
  };

  const resolveCommunityPostCharter = (author: unknown): string => {
    if (!isRecord(author)) {
      return "";
    }
    const nickname = typeof author.nickname === "string" ? author.nickname.trim() : "";
    if (nickname.length > 0) {
      return nickname;
    }
    const username = typeof author.username === "string" ? author.username.trim() : "";
    if (username.length > 0) {
      return username;
    }
    return "";
  };

  const resolveTrimmedString = (value: unknown): string => {
    if (typeof value !== "string") {
      return "";
    }
    return value.trim();
  };

  const pushBlockingProgress = (operationId: string, percent: number) => {
    if (externalDownloadProgressIdRef.current === operationId) {
      externalDownloadProgressRef.current?.(Math.max(0, Math.min(99, percent)) / 100); return;
    }
    if (currentDownloadOperationIdRef.current !== operationId) {
      return;
    }
    setDownloadProgress({ visible: true, blocking: true });
  };

  const hasVisiblePlayableNote = (chartItems: unknown): boolean => {
    if (!Array.isArray(chartItems)) {
      return false;
    }
    return chartItems.some((item) => {
      if (!item || typeof item !== "object") {
        return false;
      }
      const typedItem = item as { type?: unknown; connections?: unknown };
      if (typedItem.type === "Single" || typedItem.type === "Flick" || typedItem.type === "Skill" || typedItem.type === "Directional") {
        return true;
      }
      return typedItem.type === "Slide" && Array.isArray(typedItem.connections) && typedItem.connections.length > 0;
    });
  };

  const loadOfficialChart = async (requested?: { id: string; difficulty: OfficialDifficulty; preserveForPlay: boolean; includeMv?: boolean; progress: (ratio: number) => void }) => {
    appLog("info", "editor.action", { action: "applyImportOfficialChart" });
    const chartIdText = (requested?.id ?? importOfficialChartId).trim();
    if (!/^\d+$/.test(chartIdText)) {
      showDialog("官方谱面导入失败：\n谱面 ID 必须为正整数。", "error");
      return;
    }
    const chartId = Number.parseInt(chartIdText, 10);
    if (!Number.isFinite(chartId) || chartId < 1) {
      showDialog("官方谱面导入失败：\n谱面 ID 必须为正整数。", "error");
      return;
    }

    const difficulty = requested?.difficulty ?? importOfficialChartDifficulty;
    const importOperationId = `official-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushImportProgress = (percent: number) =>
      pushBlockingProgress(importOperationId, percent);

    startDownloadProgress(importOperationId, requested ? { progress: requested.progress } : "panel");
    try {
      pushImportProgress(15);
      // Only the official master carries MV seq; use it for manual imports too when startup loaded it.
      const snapshot = requested ? getOfficialMusicLibrary() : (() => { try { return getOfficialMusicLibrary(); } catch { return null; } })();
      const song = snapshot?.songs.find(song => song.id === chartId);
      if (requested && (!song || !song.available.includes(difficulty) || !snapshot?.metadata)) throw new UserFacingError("官方曲库中未找到所选谱面。");
      const payload = await fetchBestdoriOfficialChartImportPayload(chartId, OFFICIAL_CHART_DIFFICULTY_TO_API[difficulty],
        song && snapshot?.metadata ? { songInfo: song.info, bands: snapshot.metadata.bands, server: song.server } : undefined);
      if (song) { payload.metadata.title = song.title; payload.metadata.artist = song.artist; }
      pushImportProgress(42);
      const { chart: converted, warnings: conversionWarnings } = convertBmsToGarupaChartJson(payload.bms);
      const hasVisibleNote = hasVisiblePlayableNote(converted);
      if (!hasVisibleNote) {
        throw new UserFacingError("该官方谱面没有可用的音符。");
      }
      pushImportProgress(58);
      const bgmRef = await (async () => {
        const candidates = song && snapshot?.metadata?.sourceMedia
          ? snapshot.metadata.sourceMedia.audio[song.info.bgmId] ?? []
          : [{ server: payload.resources.server, logicalPath: payload.resources.audioLogicalPath, url: payload.resources.audioUrl }];
        const failures: string[] = [];
        let attempted = false;
        for (const candidate of availableOfficialMedia(candidates)) {
          try {
            return await materializeBestdoriMediaInWorkspace({ server: candidate.server, purpose: "bgm",
              nativeId: candidate.logicalPath, logicalPath: candidate.logicalPath,
              title: payload.audioFileName, url: candidate.url });
          } catch (error) {
            attempted = true;
            const reason = userFacingReason(error);
            if (reason !== null) failures.push(reason.replace(/。$/, ""));
            appLog("warn", "official.audio-source-failed", { chartId, server: candidate.server, error });
          }
        }
        throw new UserFacingError(failures.length ? `官方音频下载失败：${[...new Set(failures)].join("；")}`
          : attempted ? "官方音频下载失败。" : "暂未找到该歌曲的官方音频。");
      })();
      const coverRef = requested
        ? await (async () => {
            if (!song) throw new UserFacingError("官方曲库中未找到所选谱面。");
            const bytes = await readOfficialMedia(song.jacketSlot);
            const result = await resourceManager.importWorkspaceMedia({ purpose: "cover", fileName: `${song.id}-jacket.png`, mediaType: "image/png", bytes });
            if (result.status === "rejected") throw new ResourceFailureError(result.failure);
            return result.value.ref;
          })()
        : await materializeBestdoriMediaInWorkspace({
        server: payload.resources.server,
        purpose: "cover",
        nativeId: payload.resources.jacketLogicalPath,
        logicalPath: payload.resources.jacketLogicalPath,
        title: `${payload.metadata.title} cover`,
        url: payload.resources.jacketUrl,
      });
      const mvRef = payload.resources.mvUrl === null || requested?.includeMv === false
        ? null
        : await materializeBestdoriMediaInWorkspace({
            server: payload.resources.server,
            purpose: "mv",
            nativeId: payload.resources.mvLogicalPath!,
            logicalPath: payload.resources.mvLogicalPath!,
            title: `${payload.metadata.title} MV`,
            url: payload.resources.mvUrl,
          });
      pushImportProgress(82);
      let commands: ProjectStageCommand[] | undefined;
      if (payload.commandBms !== undefined) {
        const source = { chartId, server: payload.resources.server };
        try {
          commands = parseStageCommandBms(payload.commandBms, discarded =>
            appLog("warn", "official.chart.commands-discarded", { ...source, discarded }))
            .map(command => ({ ...command, beat: parseBeatNumber(command.beat, "beat") }));
        } catch (error) {
          appLog("warn", "official.chart.command-parse-failed", { ...source, error });
        }
      }
      const summary = applyParsedGarupaChartJson(converted, requested?.preserveForPlay ?? false, commands);
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({
        ...current,
        bgm: bgmRef,
        cover: coverRef,
        mv: mvRef,
      }));
      setAudioFileName(payload.audioFileName);
      setAudioDurationSec(0);
      pushImportProgress(92);
      // The master's musicDataType: from the library song, else looked up in this start's master.
      const fullLength = payload.metadata.isFullLength ?? officialSongIsFullLength(chartId);
      setMetadata((current: ChartMetadata) => ({
        ...current,
        title: resolveTrimmedString(payload.metadata.title),
        isFullLength: fullLength ?? false,
        artist: resolveTrimmedString(payload.metadata.artist),
        charter: resolveTrimmedString(payload.metadata.charter),
        difficulty: resolveCommunityPostDifficulty(payload.metadata.difficulty),
        difficultyLevel: resolveTrimmedString(payload.metadata.difficultyLevel),
        offsetMs: Number.isFinite(Number(payload.metadata.offsetMs))
          ? Math.round(Number(payload.metadata.offsetMs))
          : 0,
        mvOffsetMs: payload.metadata.mvOffsetMs,
      }));
      applyChartImportStatus(`已导入官方谱面 ${chartId}/${difficulty} 并同步歌曲信息`, summary,
        { fullLengthUnknown: fullLength === null, conversionWarnings });
      completeDownloadProgress();
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
      return true;
    } catch (error) {
      await resourceManager.reconcileCurrentChartMedia(chartMediaResources);
      completeDownloadProgress(900);
      showDialog(failureText("官方谱面导入失败", error, "official.chart.import-failed"), "error");
      return false;
    } finally {
      if (currentDownloadOperationIdRef.current === importOperationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const applyImportOfficialChart = () => loadOfficialChart();

  const applyImportCommunityChart = async (requestedId?: string, preserveForPlay = false,
    presentation: DownloadProgressPresentation = "panel"): Promise<boolean> => {
    appLog("info", "editor.action", { action: "applyImportCommunityChart" });
    const postIdText = (requestedId ?? importCommunityPostId).trim();
    if (!/^\d+$/.test(postIdText)) {
      showDialog("社区谱面导入失败：\n谱面 ID 必须为正整数。", "error");
      return false;
    }
    const postId = Number.parseInt(postIdText, 10);
    if (!Number.isSafeInteger(postId) || postId < 1) {
      showDialog("社区谱面导入失败：\n谱面 ID 必须为正整数。", "error");
      return false;
    }

    const importOperationId = `community-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const resolveFileNameFromUrl = (value: string, fallback: string): string => {
      try {
        const parsed = new URL(value);
        const tail = parsed.pathname.split("/").filter((item) => item.length > 0).pop();
        return tail && tail.trim().length > 0 ? tail : fallback;
      } catch {
        return fallback;
      }
    };
    const bestdoriServerFromUrl = (value: string): BestdoriAssetServer | null => {
      try {
        const parsed = new URL(value);
        const host = parsed.host.toLowerCase();
        if (host !== "bestdori.com" && host !== "www.bestdori.com") return null;
        const server = parsed.pathname.split("/").filter(Boolean)[1];
        return server === "jp" || server === "en" || server === "tw" || server === "cn" || server === "kr"
          ? server
          : "jp";
      } catch {
        return null;
      }
    };
    const pushImportProgress = (percent: number) =>
      pushBlockingProgress(importOperationId, percent);

    startDownloadProgress(importOperationId, presentation);
    try {
      pushImportProgress(12);
      const details = await fetchBestdoriCommunityPostDetails(postId);
      if (!details.result) {
        appLog("warn", "community.post-unavailable", { postId, code: details.code });
        throw new UserFacingError("该社区谱面不存在或已被删除。");
      }
      const post = details.post;
      if (!isBestdoriChartPost(post)) {
        appLog("warn", "community.post-not-chart", { postId, categoryName: post.categoryName, categoryId: post.categoryId });
        throw new UserFacingError("该 ID 对应的帖子不是社区谱面。");
      }
      // The details parser requires the chart; only the list omits it.
      if (post.chart === undefined) throw new UserFacingError("该社区帖子不包含谱面数据。");

      pushImportProgress(34);
      const converted = convertBestdoriV2ToGarupaChartJson(post.chart);
      const hasVisibleNote = hasVisiblePlayableNote(converted);
      if (!hasVisibleNote) {
        throw new UserFacingError("该社区谱面没有可用的音符。");
      }

      pushImportProgress(54);
      const songResources = await resolveBestdoriCommunitySongResourceUrls(post.song);

      const audioUrl = typeof songResources?.audioUrl === "string" ? songResources.audioUrl.trim() : "";
      const coverUrl = typeof songResources?.coverUrl === "string" ? songResources.coverUrl.trim() : "";
      // Bestdori assets install as registered Bestdori resources; osu! and LLSIF media come from
      // the community media hosts and install as workspace media, like test-server media.
      const installCommunityMedia = async (url: string, purpose: "bgm" | "cover", fileName: string) => {
        if (url.length === 0) return null;
        const hostScope = communitySongMediaHostScope(url);
        if (hostScope === null) throw new UserFacingError(`该社区谱面的${purpose === "bgm" ? "音频" : "封面"}来源不受支持，无法导入。`);
        if (hostScope === "bestdori") {
          return materializeBestdoriMediaInWorkspace({ server: bestdoriServerFromUrl(url)!, purpose,
            nativeId: `community-${postId}-${purpose}`, title: fileName, url });
        }
        const bytes = new Uint8Array(await (await fetchBestdoriFileBlob(url, "application/octet-stream", "社区歌曲媒体", hostScope)).arrayBuffer());
        const mediaType = detectUserMediaType(bytes);
        if (!mediaType) throw new UserFacingError(`该社区谱面的${purpose === "bgm" ? "音频" : "封面"}格式不受支持。`);
        const installed = await resourceManager.importWorkspaceMedia({ purpose, bytes, fileName, mediaType });
        if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
        return installed.value.ref;
      };
      pushImportProgress(66);
      const bgmRef = await installCommunityMedia(audioUrl, "bgm", resolveFileNameFromUrl(audioUrl, `community-post-${postId}.mp3`));
      const coverRef = await installCommunityMedia(coverUrl, "cover", `community-post-${postId}-cover`);
      pushImportProgress(82);
      const summary = applyParsedGarupaChartJson(converted, preserveForPlay);
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({
        ...current,
        bgm: bgmRef,
        cover: coverRef,
        mv: null,
        illustBackground: null,
      }));
      setAudioFileName(bgmRef === null ? "" : resolveFileNameFromUrl(audioUrl, `community-post-${postId}.mp3`));
      setAudioDurationSec(0);

      pushImportProgress(92);
      // Bestdori has no full-length mark. Posts citing an official song take the master's
      // musicDataType (fetched on its own when the library has not loaded yet); custom, llsif and osu songs are not
      // full-length.
      const fullLength = post.song.type === "bandori" || post.song.type === "original"
        ? await resolveOfficialSongFullLength(post.song.id) : false;
      setMetadata((current: ChartMetadata) => ({
        ...current,
        title: resolveTrimmedString(post.title),
        isFullLength: fullLength ?? false,
        artist: resolveTrimmedString(post.artists),
        charter: resolveCommunityPostCharter(post.author),
        difficulty: resolveCommunityPostDifficulty(post.diff),
        difficultyLevel: Number.isFinite(Number(post.level)) && Number(post.level) > 0
          ? String(Math.round(Number(post.level)))
          : "",
        offsetMs: 0,
        mvOffsetMs: 0,
      }));

      applyChartImportStatus(audioUrl.length > 0
        ? `已导入社区谱面 ${postId} 并同步歌曲信息`
        : `已导入社区谱面 ${postId}`, summary, { fullLengthUnknown: fullLength === null });
      completeDownloadProgress();
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
      return true;
    } catch (error) {
      await resourceManager.reconcileCurrentChartMedia(chartMediaResources);
      completeDownloadProgress(900);
      showDialog(failureText("社区谱面导入失败", error, "community.chart.import-failed"), "error");
      return false;
    } finally {
      if (currentDownloadOperationIdRef.current === importOperationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const loadChartForPlay = async (source: "bestdori" | "test", id: string,
    presentation: DownloadProgressPresentation = "panel"): Promise<boolean> => {
    if (source === "bestdori") return applyImportCommunityChart(id, true, presentation);
    const operationId = `test-chart-${Date.now()}`;
    const finish = startOperation("project.load-test-chart", { id });
    startDownloadProgress(operationId, presentation);
    try {
      const { chart, item } = await fetchTestServerChart(id.trim());
      const converted = convertBestdoriV2ToGarupaChartJson(chart);
      if (!hasVisiblePlayableNote(converted)) throw new UserFacingError("该测试服谱面没有可用的音符。");
      const media = async (purpose: "bgm" | "cover") => {
        const url = item[purpose]?.url;
        if (typeof url !== "string" || !url) {
          if (purpose === "bgm") throw new UserFacingError("该测试服谱面缺少歌曲音频。");
          return null;
        }
        pushBlockingProgress(operationId, purpose === "bgm" ? 40 : 70);
        const bytes = await fetchTestServerMedia(url);
        const mediaType = detectUserMediaType(bytes);
        if (!mediaType) throw new UserFacingError(`该测试服谱面的${purpose === "bgm" ? "音频" : "封面"}格式不受支持。`);
        const installed = await resourceManager.importWorkspaceMedia({purpose, bytes,
          fileName: `test-${id}-${purpose}`, mediaType});
        if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
        return installed.value.ref;
      };
      const bgm = await media("bgm"), cover = await media("cover");
      const summary = applyParsedGarupaChartJson(converted, true);
      setChartMediaResources(Object.freeze({ bgm, cover, mv: null, illustBackground: null }));
      setAudioFileName(`test-${id}-bgm`); setAudioDurationSec(0);
      setMetadata((current: ChartMetadata) => ({...current, title: resolveTrimmedString(item.title),
        artist: resolveTrimmedString(item.artists), charter: resolveTrimmedString(item.author), isFullLength: false, difficulty: "EXPERT",
        difficultyLevel: Number.isFinite(item.rating) ? String(item.rating) : "", offsetMs: 0, mvOffsetMs: 0}));
      applyChartImportStatus(`已加载测试服谱面 ${id}`, summary);
      completeDownloadProgress(); finish(); return true;
    } catch (error) {
      finish(error);
      completeDownloadProgress(900);
      showDialog(describeFailure("测试服谱面导入失败", error, "dialog"), "error"); return false;
    } finally {
      if (currentDownloadOperationIdRef.current === operationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const applyUploadCommunityChart = async () => {
    if (rejectUnprojectableChart()) return;
    appLog("info", "editor.action", { action: "applyUploadCommunityChart" });
    const uploadOperationId = `upload-community-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushUploadProgress = (percent: number) =>
      pushBlockingProgress(uploadOperationId, percent);
    const progressByStage: Record<string, number> = {
      "checking-login": 8,
      "converting-chart": 28,
      "resolving-audio": 42,
      "uploading-audio": 56,
      "resolving-cover": 68,
      "uploading-cover": 80,
      posting: 92,
    };

    startDownloadProgress(uploadOperationId);
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      const coverFileBytes = await chartMediaLease.readBytes("cover");
      if (audioFileBytes === null || coverFileBytes === null) {
        throw new UserFacingError("上传前请先在「编辑信息」中设置音频和封面。");
      }
      const parsedTags = uploadCommunityPostTags.length > 0 ? uploadCommunityPostTags : undefined;
      const result = await publishBestdoriCommunityChartFlow({
        garupaChartJson: currentProjection().json,
        metadata,
        audioFileBytes,
        audioFileName: resolveTrimmedString(audioFileName) || "song.mp3",
        audioMimeType: chartMediaLease.mediaTypes.bgm ?? "audio/mpeg",
        coverFileBytes,
        coverFileName: "cover.png",
        coverMimeType: chartMediaLease.mediaTypes.cover ?? "image/png",
        contentText: uploadCommunityPostContent,
        tags: parsedTags,
        onStage: (stage) => {
          appLog("info", "editor.upload.stage", { target: "bestdori", stage });
          const percent = progressByStage[stage];
          if (percent !== undefined) pushUploadProgress(percent);
        },
      });

      const svWarning = result.svDropped ? "（注：Bestdori 社区不支持变速，已自动忽略 SV 事件）" : "";
      completeDownloadProgress();
      showDialog(`社区谱面上传成功。\n${result.postUrl}${svWarning ? `\n${svWarning}` : ""}`);
      setIsExportJsonModalOpen(false);
    } catch (error) {
      completeDownloadProgress(900);
      showDialog(failureText("社区谱面上传失败", error, "community.chart.upload-failed"), "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const applyUploadNotGarupaServerChart = async () => {
    if (rejectUnprojectableChart()) return;
    if (!uploadChartAuthor.trim()) {
      showDialog(NOTGARUPA_AUTHOR_REQUIRED, "error");
      return;
    }
    appLog("info", "editor.action", { action: "applyUploadNotGarupaServerChart" });
    const uploadOperationId = `upload-notgarupa-server-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushUploadProgress = (percent: number) =>
      pushBlockingProgress(uploadOperationId, percent);
    const progressByStage: Record<string, number> = {
      "converting-chart": 25,
      "resolving-audio": 45,
      "resolving-cover": 65,
      uploading: 90,
    };

    startDownloadProgress(uploadOperationId);
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      const coverFileBytes = await chartMediaLease.readBytes("cover");
      if (audioFileBytes === null || coverFileBytes === null) {
        throw new UserFacingError("上传前请先在「编辑信息」中设置音频和封面。");
      }
      const illustBackgroundFileBytes = chartMediaResources.illustBackground === null
        ? null : await chartMediaLease.readBytes("illustBackground");
      const difficultyValue = Number(metadata.difficultyLevel);
      const resolvedDifficulty = Number.isFinite(difficultyValue) && difficultyValue >= 1
        ? Math.trunc(difficultyValue)
        : 1;
      const result = await uploadNotGarupaLevelFlow({
        garupaChartJson: currentProjection().json,
        metadata,
        audioFileBytes,
        audioFileName: resolveTrimmedString(audioFileName) || "song.mp3",
        audioMimeType: chartMediaLease.mediaTypes.bgm ?? "audio/mpeg",
        coverFileBytes,
        coverMimeType: chartMediaLease.mediaTypes.cover ?? "image/png",
        illustBackgroundFileBytes,
        illustBackgroundMimeType: chartMediaLease.mediaTypes.illustBackground ?? null,
        author: uploadChartAuthor,
        description: uploadCommunityPostContent,
        tags: uploadCommunityPostTags,
        difficulty: resolvedDifficulty,
        onStage: (stage) => {
          appLog("info", "editor.upload.stage", { target: "notgarupa", stage });
          const percent = progressByStage[stage];
          if (percent !== undefined) pushUploadProgress(percent);
        },
      });

      completeDownloadProgress();
      showDialog(`NotGarupa 上传成功。\nID：${result.uid}\n${result.levelUrl}`);
      setIsExportJsonModalOpen(false);
    } catch (error) {
      completeDownloadProgress(900);
      showDialog(failureText("NotGarupa 上传失败", error, "notgarupa.chart.upload-failed"), "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const applyUploadTestServerChart = async () => {
    if (rejectUnprojectableChart()) return;
    appLog("info", "editor.action", { action: "applyUploadTestServerChart" });
    const uploadOperationId = `upload-test-server-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushUploadProgress = (percent: number) =>
      pushBlockingProgress(uploadOperationId, percent);
    const progressByStage: Record<string, number> = {
      "converting-chart": 30,
      "resolving-audio": 55,
      uploading: 90,
    };

    startDownloadProgress(uploadOperationId);
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      if (audioFileBytes === null) {
        throw new UserFacingError("上传前请先在「编辑信息」中设置音频。");
      }
      const difficultyValue = Number(metadata.difficultyLevel);
      const resolvedDifficulty = Number.isFinite(difficultyValue) && difficultyValue >= 0
        ? Math.trunc(difficultyValue)
        : undefined;
      const result = await uploadSonolusLevelFlow({
        garupaChartJson: currentProjection().json,
        metadata,
        audioFileBytes,
        audioFileName: resolveTrimmedString(audioFileName) || "song.mp3",
        audioMimeType: chartMediaLease.mediaTypes.bgm ?? "audio/mpeg",
        difficulty: resolvedDifficulty,
        lifetime: uploadTestLifetime,
        hidden: uploadTestHidden,
        onStage: (stage) => {
          appLog("info", "editor.upload.stage", { target: "test-server", stage });
          const percent = progressByStage[stage];
          if (percent !== undefined) pushUploadProgress(percent);
        },
      });

      const svWarning = result.svDropped ? "\n注：测试服不支持变速，已自动忽略 SV 事件。" : "";
      completeDownloadProgress();
      const retention = `保留 ${uploadTestLifetime / 3600} 小时${uploadTestHidden ? "（已隐藏，可在测试服搜索中输入此 ID 游玩）" : ""}`;
      showDialog(`测试服上传成功。\nID：${result.uid}\n${retention}${svWarning}`);
    } catch (error) {
      completeDownloadProgress(900);
      showDialog(failureText("测试服上传失败", error, "test-server.chart.upload-failed"), "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  const handleJsonImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedPath = event.currentTarget.value;
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }
    const previousSelectedPath = importJsonSelectedPath;
    setImportJsonSelectedPath(pickedPath || file.name);

    try {
      const text = await file.text();
      const parsed: unknown = parseChartJsonText(text, "谱面文件");
      const summary = applyParsedGarupaChartJson(parsed);
      applyChartImportStatus(`已导入 ${file.name}`, summary);
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
    } catch (error) {
      setImportJsonSelectedPath(previousSelectedPath);
      showDialog(failureText("谱面文件导入失败", error, "editor.chart.import-file-failed"), "error");
    }
  };

  const handleBestdoriV2Import = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedPath = event.currentTarget.value;
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }
    const previousSelectedPath = importBestdoriV2SelectedPath;
    setImportBestdoriV2SelectedPath(pickedPath || file.name);

    try {
      const text = await file.text();
      const parsed: unknown = parseChartJsonText(text, "谱面文件");
      const converted = convertBestdoriV2ToGarupaChartJson(parsed);
      editingCurrentChart.current = false;
      setImportJsonText(formatChartCode(JSON.stringify(converted)));
      setImportJsonModalLevel("chart");
    } catch (error) {
      setImportBestdoriV2SelectedPath(previousSelectedPath);
      showDialog(failureText("Bestdori V2 谱面导入失败", error, "editor.chart.import-bestdori-v2-failed"), "error");
    }
  };

  const openAppSettings = () => {
    setIsAppSettingsOpen(true);
  };

  const importWorkspaceMedia = async (
    purpose: "bgm" | "cover" | "mv" | "illust-background",
    file: File,
  ) => {
    const imported = await resourceManager.importWorkspaceMedia({
      purpose,
      fileName: file.name,
      mediaType: file.type || "application/octet-stream",
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    if (imported.status === "rejected") {
      throw new ResourceFailureError(imported.failure);
    }
    return imported.value.ref;
  };

  const handleCoverUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("cover", file).then((cover) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, cover }));
    }).catch((error) => showDialog(failureText("封面导入失败", error, "editor.media.cover-import-failed"), "error"));
  };

  const handleAudioUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("bgm", file).then((bgm) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, bgm }));
      setAudioFileName(file.name);
      setAudioDurationSec(0);
    }).catch((error) => showDialog(failureText("音频导入失败", error, "editor.media.bgm-import-failed"), "error"));
  };

  const handleMvUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("mv", file).then((mv) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, mv }));
    }).catch((error) => showDialog(failureText("MV 导入失败", error, "editor.media.mv-import-failed"), "error"));
  };

  const handleIllustBackgroundUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("illust-background", file).then((illustBackground) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, illustBackground }));
    }).catch((error) => showDialog(failureText("自定义背景导入失败", error, "editor.media.background-import-failed"), "error"));
  };

  const removeIllustBackground = () => {
    setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, illustBackground: null }));
  };

  /**
   * 编辑信息's 确定: imports the media chosen there, then applies them and the metadata together; when an import fails
   * nothing is applied. `null` removes the MV, the custom background or the audio; an absent medium stays as it is.
   */
  const applySongInformationEdit = async (edit: {
    metadata: ChartMetadata; cover?: File; mv?: File | null; illustBackground?: File | null; audio?: File | null;
  }, options?: {
    /** Run once the media are imported, before anything is applied (a new project clearing the current one). */
    beforeApply?(): void;
  }): Promise<boolean> => {
    try {
      const [cover, mv, illustBackground, bgm] = await Promise.all([
        edit.cover ? importWorkspaceMedia("cover", edit.cover) : undefined,
        edit.mv ? importWorkspaceMedia("mv", edit.mv) : edit.mv,
        edit.illustBackground ? importWorkspaceMedia("illust-background", edit.illustBackground) : edit.illustBackground,
        edit.audio ? importWorkspaceMedia("bgm", edit.audio) : edit.audio,
      ]);
      options?.beforeApply?.();
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current,
        ...(cover ? { cover } : {}), ...(mv !== undefined ? { mv } : {}),
        ...(illustBackground !== undefined ? { illustBackground } : {}),
        ...(bgm !== undefined ? { bgm } : {}) }));
      if (edit.audio !== undefined) {
        // As the audio upload and the community import set them.
        setAudioFileName(edit.audio ? edit.audio.name : "");
        setAudioDurationSec(0);
      }
      setMetadata(edit.metadata);
      return true;
    } catch (error) {
      showDialog(failureText("歌曲信息保存失败", error, "editor.song-info.save-failed"), "error");
      return false;
    }
  };

  // A preset saved while the window is minimized waits for the window to be restored.
  const pendingWindowPresetRef = useRef<{ presetId: string; options?: { silent?: boolean } } | null>(null);
  const applyWindowPresetRef = useRef<(presetId: string, options?: { silent?: boolean }) => Promise<void>>(async () => {});
  useEffect(() => {
    if (!isTauriRuntimeEnvironment()) return;
    let appWindow: any;
    try { appWindow = getCurrentWindow(); } catch { return; }
    if (!appWindow) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    // Restoring raises a resize on Windows and Linux; a focus change also covers platforms
    // that restore without one. Neither listener shows or focuses the window.
    const applyPending = async () => {
      const pending = pendingWindowPresetRef.current;
      if (!pending || await appWindow.isMinimized().catch(() => true)) return;
      pendingWindowPresetRef.current = null;
      await applyWindowPresetRef.current(pending.presetId, pending.options);
    };
    for (const subscribe of [appWindow.onResized, appWindow.onFocusChanged]) {
      void subscribe.call(appWindow, () => void applyPending()).then((unlisten: UnlistenFn) => {
        if (disposed) unlisten(); else unlisteners.push(unlisten);
      }).catch(() => {});
    }
    return () => { disposed = true; unlisteners.forEach(unlisten => unlisten()); };
  }, [getCurrentWindow]);

  const applyWindowPresetById = async (
    presetId: string,
    options?: { silent?: boolean },
  ) => {
    const preset =
      WINDOW_SIZE_PRESETS.find((item: any) => item.id === presetId)
      ?? WINDOW_SIZE_PRESETS[0];
    if (!preset) {
      if (!options?.silent) {
        showDialog("未找到可用分辨率预设。");
      }
      return;
    }

    try {
      const appWindow = getCurrentWindow();
      if (!appWindow) {
        if (!options?.silent) {
          showDialog("当前窗口不可用，无法调整分辨率。");
        }
        return;
      }

      // setSize on a minimized window leaves the size it restores to unchanged.
      if (await appWindow.isMinimized().catch(() => false)) {
        pendingWindowPresetRef.current = { presetId, options };
        if (!options?.silent) {
          showDialog(`窗口分辨率将在窗口还原后设置为 ${preset.label}。`);
        }
        return;
      }
      pendingWindowPresetRef.current = null;

      // Best-effort: some environments/capability sets may reject this.
      try {
        await appWindow.unmaximize();
      } catch {
        // ignore
      }

      const normalizePositivePixel = (value: unknown): number | null => {
        const numeric = Number(value);
        if (!Number.isFinite(numeric) || numeric <= 0) {
          return null;
        }
        return Math.max(1, Math.floor(numeric));
      };
      const requestedWidth = normalizePositivePixel(preset.width) ?? 1;
      const requestedHeight = normalizePositivePixel(preset.height) ?? 1;

      let nonClientExtraWidth = 0;
      let nonClientExtraHeight = 0;
      try {
        const [innerSize, outerSize] = await Promise.all([
          typeof (appWindow as any).innerSize === "function" ? (appWindow as any).innerSize() : Promise.resolve(null),
          typeof (appWindow as any).outerSize === "function" ? (appWindow as any).outerSize() : Promise.resolve(null),
        ]);
        const innerWidth = normalizePositivePixel((innerSize as { width?: unknown } | null)?.width);
        const innerHeight = normalizePositivePixel((innerSize as { height?: unknown } | null)?.height);
        const outerWidth = normalizePositivePixel((outerSize as { width?: unknown } | null)?.width);
        const outerHeight = normalizePositivePixel((outerSize as { height?: unknown } | null)?.height);
        if (innerWidth !== null && outerWidth !== null) {
          nonClientExtraWidth = Math.max(0, outerWidth - innerWidth);
        }
        if (innerHeight !== null && outerHeight !== null) {
          nonClientExtraHeight = Math.max(0, outerHeight - innerHeight);
        }
      } catch {
        // ignore size probing failures
      }

      const screenAvailableWidth = normalizePositivePixel(window.screen?.availWidth);
      const screenAvailableHeight = normalizePositivePixel(window.screen?.availHeight);
      const maxLogicalInnerWidth = screenAvailableWidth !== null
        ? Math.max(320, screenAvailableWidth - nonClientExtraWidth)
        : null;
      const maxLogicalInnerHeight = screenAvailableHeight !== null
        ? Math.max(240, screenAvailableHeight - nonClientExtraHeight)
        : null;
      const nextWidth = maxLogicalInnerWidth !== null
        ? Math.min(requestedWidth, maxLogicalInnerWidth)
        : requestedWidth;
      const nextHeight = maxLogicalInnerHeight !== null
        ? Math.min(requestedHeight, maxLogicalInnerHeight)
        : requestedHeight;

      let resized = false;
      try {
        await appWindow.setSize(new LogicalSize(nextWidth, nextHeight));
        resized = true;
      } catch {
        // Fallback for API/runtime differences.
        await appWindow.setSize({
          type: "Logical",
          width: nextWidth,
          height: nextHeight,
        } as any);
        resized = true;
      }

      if (!resized) {
        throw new Error("setSize was not applied.");
      }

      // Best-effort center, do not fail whole action if this step is blocked.
      try {
        await appWindow.center();
      } catch {
        // ignore
      }
    } catch (error) {
      if (!options?.silent) {
        showDialog(failureText("窗口分辨率设置失败", error, "editor.window.resize-failed"), "error");
      }
    }
  };
  applyWindowPresetRef.current = applyWindowPresetById;

  const applyBestdoriSkinSelection = async (
    selection: SkinSelection,
  ) => {
    const initialNormalized = normalizeSkinSelection(selection);
    const finishSkin = startOperation("editor.skin.apply", { selection: initialNormalized });
    const sequence = skinApplySeqRef.current + 1;
    skinApplySeqRef.current = sequence;
    const downloadOperationId = `skin-resource-${sequence}`;

    setIsSkinApplying(true);
    startDownloadProgress(downloadOperationId);

    const loadNormalizedSkin = async (candidate: SkinSelection) => {
      let normalized = candidate;
      // Older catalog merging selected TW HABAHIRO even without its sample package.
      // Repair that saved selection to a complete source (JP is builtin), never mixing servers.
      if (normalized.rhythmRipName === "habahiro" && normalized.rhythmServer === "tw") {
        const cachedCatalog = await resourceManager.loadCachedCatalog("bestdori");
        const twHasSample = cachedCatalog.status === "accepted" && cachedCatalog.value !== null &&
          cachedCatalog.value.resources.some(resource => resource.source.server === "tw" &&
            resource.source.family === "noteskin" && resource.source.nativeId === "habahiro_sample");
        if (!twHasSample) {
          const replacement = cachedCatalog.status === "accepted" && cachedCatalog.value !== null
            ? buildBestdoriSkinCatalogOptionsFromDescriptors(cachedCatalog.value.resources)
                .resources.habahiroRhythm.habahiro
            : null;
          const nextServer = replacement?.server ?? "jp";
          appLog("warn", "editor.skin.repair-incomplete-habahiro-source", {
            previousServer: normalized.rhythmServer, server: nextServer,
          });
          normalized = { ...normalized, rhythmServer: nextServer };
        }
      }
      const resourceRefs = {
        "skin.rhythm": requireSkinPackageRef(normalized.rhythmServer, "noteskin", normalized.rhythmRipName),
        "skin.directional": requireSkinPackageRef(normalized.directionalServer, "noteskin", normalized.directionalRipName),
        "skin.rhythm-se": requireSkinPackageRef(normalized.rhythmSeServer, "tapseskin", normalized.rhythmSeRipName),
        "skin.directional-se": requireSkinPackageRef(normalized.directionalSeServer, "tapseskin", normalized.directionalSeRipName),
        "skin.field": requireSkinPackageRef(normalized.fieldSkinServer, "fieldskin", normalized.fieldSkinRipName),
        "skin.background": requireSkinPackageRef(normalized.bgSkinServer, "bgskin", normalized.bgSkinRipName),
        "skin.judge": requireSkinPackageRef(normalized.judgeSkinServer, "judgeskin", normalized.judgeSkinRipName),
        "skin.common-se": requireSkinPackageRef(normalized.rhythmSeServer, "sound-common", "common"),
      } as const;
      const sampleResourceRefs = {
        "skin.rhythm-sample": requireSkinPackageRef(
          normalized.rhythmServer,
          "noteskin",
          bestdoriNoteskinSampleNativeId(normalized.rhythmRipName),
        ),
        "skin.directional-sample": requireSkinPackageRef(
          normalized.directionalServer,
          "noteskin",
          bestdoriNoteskinSampleNativeId(normalized.directionalRipName),
        ),
      } as const;
      const allRefs = Object.freeze({
        ...resourceRefs,
        ...sampleResourceRefs,
      });
      const preparedCatalog = await resourceManager.prepareCatalogForRefs("bestdori", Object.values(allRefs));
      if (preparedCatalog.status === "rejected") {
        throw new ResourceFailureError(preparedCatalog.failure);
      }
      const snapshot = await resourceManager.createSnapshotFromRefs(allRefs);
      if (snapshot.status === "rejected") {
        throw new ResourceFailureError(snapshot.failure);
      }
      const lease = await resourceManager.acquireSnapshot(snapshot.value.snapshotId);
      if (lease.status === "rejected") {
        throw new ResourceFailureError(lease.failure);
      }
      const nextApplied = await decodeAppliedSkinResources(lease.value, {
        rhythm: normalized.rhythmRipName,
        directional: normalized.directionalRipName,
        judge: normalized.judgeSkinRipName,
      });
      return { normalized, resourceRefs, nextApplied };
    };

    try {
      let appliedResult: Awaited<ReturnType<typeof loadNormalizedSkin>>;
      let fellBackToDefault = false;
      try {
        appliedResult = await loadNormalizedSkin(initialNormalized);
      } catch (primaryError) {
        const defaultSelection = normalizeSkinSelection(DEFAULT_SKIN_SELECTION);
        const canFallbackToDefault = appliedSkinResourcesRef.current === null &&
          JSON.stringify(initialNormalized) !== JSON.stringify(defaultSelection);
        if (!canFallbackToDefault) throw primaryError;
        appLog("warn", "editor.skin.offline-fallback-default", {
          requested: initialNormalized,
          error: primaryError,
        });
        appliedResult = await loadNormalizedSkin(defaultSelection);
        fellBackToDefault = true;
      }

      const { normalized, resourceRefs, nextApplied } = appliedResult;
      if (skinApplySeqRef.current !== sequence) {
        finishSkin(undefined, { superseded: true });
        await nextApplied.dispose();
        return;
      }
      const selected = resourceManager.replaceSelection(resourceRefs);
      if (selected.status === "rejected") {
        await nextApplied.dispose();
        throw new ResourceFailureError(selected.failure);
      }
      const previousApplied = appliedSkinResourcesRef.current;
      appliedSkinResourcesRef.current = nextApplied;
      setAppliedSkinResources(nextApplied);
      setSkinAssets(nextApplied.note);
      setSkinSelection(normalized);
      // A fallback only changes what is shown; the saved selection stays and loads again on the next start.
      setUnloadedSavedSkinSelection(fellBackToDefault ? initialNormalized : null);
      await previousApplied?.dispose();

      finishSkin(undefined, fellBackToDefault ? { fallbackToDefault: true } : undefined);
      completeDownloadProgress();
      if (fellBackToDefault) {
        showDialog("无法加载上次保存的皮肤，已临时切换为默认皮肤。", "info");
      }
    } catch (error) {
      if (skinApplySeqRef.current !== sequence) {
        finishSkin(undefined, { superseded: true });
        return;
      }
      completeDownloadProgress(900);
      finishSkin(error instanceof ResourceFailureError ? error.failure : error);
      showDialog(describeFailure("皮肤加载失败", error, "dialog"), "error");
    } finally {
      if (skinApplySeqRef.current === sequence) {
        setIsSkinApplying(false);
        currentDownloadOperationIdRef.current = null;
      }
    }
  };

  useEffect(() => {
    applyBestdoriSkinSelectionRef.current = applyBestdoriSkinSelection;
  }, [applyBestdoriSkinSelection, applyBestdoriSkinSelectionRef]);



  return {
    isImportJsonModalOpen,
    importJsonModalLevel,
    importJsonText,
    importOfficialChartId,
    importOfficialChartDifficulty,
    importCommunityPostId,
    uploadCommunityPostContent,
    uploadChartAuthor,
    uploadCommunityPostTags,
    importJsonSelectedPath,
    importBestdoriV2SelectedPath,
    setImportJsonText,
    setImportOfficialChartId,
    setImportOfficialChartDifficulty,
    setImportCommunityPostId,
    setUploadCommunityPostContent,
    setUploadChartAuthor,
    setUploadCommunityPostTags,
    uploadTestLifetime,
    setUploadTestLifetime,
    uploadTestHidden,
    setUploadTestHidden,
    applyImportJsonText,
    applyImportOfficialChart,
    applyImportCommunityChart,
    loadChartForPlay,
    loadOfficialChart,
    applyUploadCommunityChart,
    applyUploadNotGarupaServerChart,
    applyUploadTestServerChart,
    openImportJsonModal,
    closeImportJsonModal,
    openImportJsonModalBestdoriV2Level,
    isExportJsonModalOpen,
    closeExportJsonModal,
    exportBestdoriV2ToFile, stageFileInput, importStageFile, exportStageFile,
    undoLastNote,
    redoLastNote,
    clearAllNotes,
    downloadJson,
    triggerJsonImport,
    triggerBestdoriV2Import,
    handleJsonImport,
    handleBestdoriV2Import,
    openAppSettings,
    handleCoverUpload,
    handleAudioUpload,
    handleMvUpload,
    handleIllustBackgroundUpload,
    removeIllustBackground,
    applySongInformationEdit,
    applyWindowPresetById,
    applyBestdoriSkinSelection,
    downloadProgress,
  };
};

