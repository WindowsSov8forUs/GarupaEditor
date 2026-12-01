import { availableOfficialMedia } from "../../services/officialMusicSources";
import { getOfficialMusicLibrary, officialSongIsFullLength, readOfficialMedia, type OfficialDifficulty } from "../../services/officialMusicLibrary";
import { isMobileRuntime, saveFileToDevice } from "../mobileRuntime";
import { TEST_SERVER_DEFAULT_LIFETIME } from "../../components/ExportJsonModal";

import { detectUserMediaType } from "../../resources/userMediaFormat";
import { ChartProjectionError, projectGarupaChart } from "../../project/projectChartAdapter";
import { userFacingErrorMessage } from "../../services/downloadError";
import { ResourceFailureError } from "../../resources/contracts";
import { appLog, startOperation } from "../../logging/applicationLogger";
import { loggedInvoke as invoke } from "../../logging/applicationLogger";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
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
const DOWNLOAD_PROGRESS_EVENT_NAME = "download-progress";
type DownloadProgressPresentation = "panel" | { progress(ratio: number): void };

type DownloadProgressPayload = {
  operationId?: string;
  scopeId?: string;
  scopeLabel?: string;
  status?: string;
  message?: string;
  fileName?: string | null;
  fileIndex?: number | null;
  fileTotal?: number | null;
  fileRatio?: number | null;
  scopeRatio?: number;
};

type DownloadScopeProgressState = {
  scopeLabel: string;
  fileTotal: number;
  scopeRatio: number;
};

type DownloadProgressUiState = {
  visible: boolean;
  blocking: boolean;
  percent: number;
  message: string;
  logs: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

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
    onNewProject,
    metadata,
    settings,
    appOptionSettings,
    chartMediaResources,
    setChartMediaResources,
    chartMediaLease,
    skinSelection,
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
    setPendingSkinSelection,
    applyBestdoriSkinSelectionRef,
    setAudioDurationSec,
    setAudioFileName,
    audioFileName,
    jsonImportRef,
    bestdoriV2ImportRef,
    sanitizeFileName,
    setIsAppSettingsOpen,
    setIsSkinSettingsOpen,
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
    NOTE_SPECS,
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

  const parseFiniteNumber = (value: unknown, label: string): number => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      throw new Error(`${label} must be a finite number`);
    }
    return numeric;
  };

  const parseIntegerNumber = (value: unknown, label: string): number => {
    const numeric = parseFiniteNumber(value, label);
    if (!Number.isInteger(numeric)) {
      throw new Error(`${label} must be an integer`);
    }
    return numeric;
  };

  const parsePositiveIntegerNumber = (value: unknown, label: string): number => {
    const numeric = parseIntegerNumber(value, label);
    if (numeric < 1) {
      throw new Error(`${label} must be >= 1`);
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
      throw new Error(`${label}.type is required`);
    }

    if (rawType === "Directional") {
      const beat = parseBeatNumber(source.beat, `${label}.beat`);
      const lane = parseLaneNumber(source.lane, `${label}.lane`);
      const width = parsePositiveIntegerNumber(source.width, `${label}.width`);
      const timingGroup = parseTimingGroupId(source.timingGroup, `${label}.timingGroup`, fallbackTimingGroup);
      const rawDirection = source.direction;
      if (rawDirection !== "Left" && rawDirection !== "Right") {
        throw new Error(`${label}.direction must be Left or Right`);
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
      throw new Error(`${label}: Hidden is only allowed inside Slide.connections`);
    }

    if (rawType !== "Single" && rawType !== "Flick" && rawType !== "Skill" && rawType !== "Hidden") {
      throw new Error(`${label}.type is invalid: ${String(rawType)}`);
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

  // A chart that cannot be projected stays editable; export and upload explain why and stop.
  const projection = useMemo((): { json: GarupaChartJson; error: string | null } => {
    try { return { json: projectGarupaChart(project), error: null }; } catch (error) {
      if (error instanceof ChartProjectionError) return { json: [], error: error.message };
      throw error;
    }
  }, [project.chart, project.metadata]);
  const garupaChartJson = projection.json;
  const garupaChartJsonText = useMemo(() => projection.error === null ? JSON.stringify(projection.json) : "", [projection]);
  const rejectUnprojectableChart = (): boolean => {
    if (projection.error === null) return false;
    showDialog(projection.error, "error");
    return true;
  };
  const [isImportJsonModalOpen, setIsImportJsonModalOpen] = useState(false);
  const [importJsonModalLevel, setImportJsonModalLevel] = useState<ImportJsonModalLevel>("chart");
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
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressUiState>({
    visible: false,
    blocking: false,
    percent: 0,
    message: "",
    logs: [],
  });
  const currentDownloadOperationIdRef = useRef<string | null>(null);
  const externalDownloadProgressIdRef = useRef<string | null>(null);
  const externalDownloadProgressRef = useRef<((ratio: number) => void) | null>(null);
  const downloadScopeMapRef = useRef<Map<string, DownloadScopeProgressState>>(new Map());
  const downloadLogRef = useRef<string[]>([]);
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
          ? { visible: false, blocking: false, percent: 0, message: "", logs: [] }
          : previous,
      );
      return;
    }
    downloadProgressHideTimerRef.current = window.setTimeout(() => {
      setDownloadProgress({ visible: false, blocking: false, percent: 0, message: "", logs: [] });
      downloadProgressHideTimerRef.current = null;
    }, delayMs);
  };

  const startDownloadProgress = (operationId: string, message: string, presentation: DownloadProgressPresentation = "panel") => {
    clearDownloadProgressHideTimer();
    currentDownloadOperationIdRef.current = operationId;
    downloadScopeMapRef.current = new Map();
    downloadLogRef.current = [message];
    externalDownloadProgressIdRef.current = presentation !== "panel" ? operationId : null;
    externalDownloadProgressRef.current = presentation !== "panel" ? presentation.progress : null;
    if (presentation !== "panel") { hideDownloadProgress(); presentation.progress(0); return; }
    setDownloadProgress({
      visible: true,
      blocking: true,
      percent: 0,
      message,
      logs: [message],
    });
  };

  const completeDownloadProgress = (message: string, delayMs = 420) => {
    if (currentDownloadOperationIdRef.current !== null &&
      externalDownloadProgressIdRef.current === currentDownloadOperationIdRef.current) {
      return; // The caller completes/releases its indicator after the operation result.
    }
    const nextLogs = [...downloadLogRef.current, message];
    const compactLogs = nextLogs.slice(-2);
    downloadLogRef.current = compactLogs;
    setDownloadProgress({
      visible: true,
      blocking: false,
      percent: 100,
      message,
      logs: compactLogs,
    });
    hideDownloadProgress(delayMs);
  };

  useEffect(() => {
    if (!isTauriRuntimeEnvironment()) {
      return;
    }

    let unlisten: UnlistenFn | null = null;
    let disposed = false;

    const attach = async () => {
      try {
        unlisten = await listen<DownloadProgressPayload>(DOWNLOAD_PROGRESS_EVENT_NAME, (event) => {
          const payload = event.payload;
          if (!payload || typeof payload.operationId !== "string" || payload.operationId.length === 0) {
            return;
          }

          // Late completion events must not reopen the panel after page navigation.
          const currentOperationId = currentDownloadOperationIdRef.current;
          if (!currentOperationId && payload.operationId === externalDownloadProgressIdRef.current) return;
          if (currentOperationId && payload.operationId !== currentOperationId) {
            return;
          }

          if (!currentOperationId) {
            currentDownloadOperationIdRef.current = payload.operationId;
          }

          const scopeId =
            typeof payload.scopeId === "string" && payload.scopeId.length > 0
              ? payload.scopeId
              : "default";
          const scopeLabel =
            typeof payload.scopeLabel === "string" && payload.scopeLabel.length > 0
              ? payload.scopeLabel
              : "下载资源";
          const fileTotal =
            typeof payload.fileTotal === "number" && Number.isFinite(payload.fileTotal) && payload.fileTotal > 0
              ? Math.round(payload.fileTotal)
              : (downloadScopeMapRef.current.get(scopeId)?.fileTotal ?? 1);
          const scopeRatio =
            typeof payload.scopeRatio === "number" && Number.isFinite(payload.scopeRatio)
              ? Math.max(0, Math.min(1, payload.scopeRatio))
              : (downloadScopeMapRef.current.get(scopeId)?.scopeRatio ?? 0);

          downloadScopeMapRef.current.set(scopeId, {
            scopeLabel,
            fileTotal,
            scopeRatio,
          });

          const scopeStates = Array.from(downloadScopeMapRef.current.values());
          const weightedTotal = scopeStates.reduce(
            (sum, scope) => sum + Math.max(1, scope.fileTotal),
            0,
          );
          const weightedProgress = scopeStates.reduce(
            (sum, scope) => sum + scope.scopeRatio * Math.max(1, scope.fileTotal),
            0,
          );
          const overallRatio = weightedTotal > 0 ? weightedProgress / weightedTotal : 0;
          const percent = Math.max(0, Math.min(100, Math.round(overallRatio * 100)));
          if (currentOperationId && externalDownloadProgressIdRef.current === currentOperationId) {
            externalDownloadProgressRef.current?.(overallRatio); return;
          }

          const message =
            typeof payload.message === "string" && payload.message.trim().length > 0
              ? payload.message.trim()
              : `${scopeLabel} 下载中…`;
          const previousLogs = downloadLogRef.current;
          const nextLogs = previousLogs[previousLogs.length - 1] === message
            ? previousLogs
            : [...previousLogs, message].slice(-2);
          downloadLogRef.current = nextLogs;

          setDownloadProgress((previous) => ({
            visible: true,
            blocking: previous.blocking,
            percent,
            message,
            logs: nextLogs,
          }));
        });
      } catch {
        // ignore listener failures in non-tauri or restricted runtime
      }
    };

    void attach();

    return () => {
      disposed = true;
      clearDownloadProgressHideTimer();
      if (unlisten) {
        void unlisten();
      }
      if (disposed) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
        downloadLogRef.current = [];
      }
    };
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
    showDialog("确定清空所有音符吗？此操作不可撤销。", "warning", { onConfirm: executeClearAllNotes });
  }, [executeClearAllNotes, showDialog]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTypingTarget =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;

      if (isTypingTarget) {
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
    NOTE_SPECS,
    NOTE_TYPES,
    appOptionSettings.spRhythmNoteEnabled,
    clearSelection,
    confirmClearAllNotes,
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

  /** 导出为 Bestdori V2: the chart as Bestdori V2 JSON, saved to a file the user picks. */
  const exportBestdoriV2ToFile = async () => {
    appLog("info", "editor.action", { action: "exportBestdoriV2ToFile" });
    if (isExportJsonSaving || rejectUnprojectableChart()) return;
    const fileName = `${sanitizeFileName(metadata.title).replace(/\.json$/i, "")}.bestdori.json`;
    try {
      const jsonText = JSON.stringify(convertGarupaChartJsonToBestdoriV2(garupaChartJson));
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
      if (savedPath) showDialog(`已导出 Bestdori V2 谱面到 ${savedPath.replace(/\\/g, "/")}`);
    } catch (error) {
      showDialog(`导出 Bestdori V2 谱面失败：\n${userFacingErrorMessage(error)}`, "error");
    } finally {
      setIsExportJsonSaving(false);
    }
  };

  const triggerJsonImport = () => {
    jsonImportRef.current?.click();
  };

  const triggerBestdoriV2Import = () => {
    bestdoriV2ImportRef.current?.click();
  };

  const openImportJsonModal = () => {
    setImportJsonText(formatChartCode(garupaChartJsonText));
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

  const applyParsedGarupaChartJson = (parsed: unknown, preserveForPlay = false): AppliedGarupaChartJsonSummary => {
    if (!Array.isArray(parsed)) {
      throw new Error("Chart JSON top-level must be an array.");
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
        throw new Error(`item[${itemIndex}] must be an object`);
      }

      const itemType = rawItem.type;
      if (typeof itemType !== "string") {
        throw new Error(`item[${itemIndex}].type is required`);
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
          throw new Error(`item[${itemIndex}].connections must be an array`);
        }
        if (rawConnections.length === 0) {
          throw new Error(`item[${itemIndex}].connections cannot be empty`);
        }

        const chainTimingGroup = parseTimingGroupId(rawItem.timingGroup, `item[${itemIndex}].timingGroup`, GLOBAL_TIMING_GROUP_ID);
        const noteIds: string[] = [];
        rawConnections.forEach((rawConnection, connectionIndex) => {
          if (!isRecord(rawConnection)) {
            throw new Error(`item[${itemIndex}].connections[${connectionIndex}] must be an object`);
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
          throw new Error(`item[${itemIndex}].long must be true when present`);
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
          throw new Error(`item[${itemIndex}]: Header requires data ${GARUPA_HEADER_HABAHIRO} and no beat`);
        }
        habahiroHeaderCount += 1;
        return;
      }

      if (itemType === "System") {
        if (rawItem.data !== GARUPA_SYSTEM_LANE_CHANGE) {
          throw new Error(`item[${itemIndex}].data is invalid: ${String(rawItem.data)}`);
        }
        rawLaneChangeBeats.push(parseBeatNumber(rawItem.beat, `item[${itemIndex}].beat`));
        return;
      }

      if (itemType === "Hidden") {
        throw new Error(`item[${itemIndex}]: Hidden is only allowed inside Slide.connections`);
      }

      const parsedTopLevel = parseJsonNoteRecord(rawItem, `item[${itemIndex}]`, false);
      topLevelParsedNotes.push(parsedTopLevel);
    });

    if (rawBpmItems.length === 0) {
      throw new Error("Chart JSON must include at least one BPM item.");
    }
    if (habahiroHeaderCount > 1) {
      throw new Error(`Chart JSON allows at most one ${GARUPA_HEADER_HABAHIRO} Header.`);
    }
    if (rawLaneChangeBeats.length > 0 && habahiroHeaderCount === 0) {
      throw new Error(`${GARUPA_SYSTEM_LANE_CHANGE} requires the ${GARUPA_HEADER_HABAHIRO} Header.`);
    }
    const chartHabahiro = habahiroHeaderCount === 1;

    const slideTopLevelConflictKeys = new Set(
      slideParsedNotes
        .filter(({ note }) => note.type !== "hidden")
        .map(({ key }) => key),
    );

    for (const parsedTopLevel of topLevelParsedNotes) {
      if (slideTopLevelConflictKeys.has(parsedTopLevel.key)) {
        throw new Error(
          "A note in Slide.connections cannot also appear at top-level with identical data.",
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
      throw new Error(
        `item[${baseBpmSource.sourceIndex}].value must be > 0 when this BPM item is used as beat=0 base.`,
      );
    }

    for (let index = 0; index < rawBpmItems.length; index += 1) {
      if (index === baseBpmIndex) {
        continue;
      }
      const item = rawBpmItems[index];
      if (normalizeEventBpmForWrite(item.value, baseBpm) === null) {
        throw new Error(`item[${item.sourceIndex}].value cannot be 0 for non-base BPM.`);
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
      throw new Error("按 Beat 顺序最后一个 BPM 不能为负数。");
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
    if (shouldRegressExGarupaOnImport && isChartUsingExGarupa(regressedChartState)) {
      regressedChartState = regressChartWithoutExGarupa(regressedChartState);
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

    onNewProject(preserveForPlay);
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
      ...(options.conversionWarnings ?? []).map((warning) => `BMS 转换：${warning}。`),
      options.fullLengthUnknown ? "无法确定是否为完整版，可在歌曲设定中修改。" : "",
      approxEq(summary.beatOffset, 0) ? "" : `最早的 BPM 位于第 ${summary.beatOffset} 拍，已将整份谱面平移为从第 0 拍开始。`,
      summary.regressedExGarupa ? "当前未启用 ExGarupa，已移除变速与时间组，滑条的特殊节点改为普通节点。" : "",
      summary.regressedSpRhythm ? "当前未启用 SP 节奏图示，方向滑键已改为普通滑键。" : "",
      summary.regressedHabahiro ? "谱面没有 #HABAHIRO 谱面头，宽音符（方向滑键除外）已改为宽度 1。" : "",
      summary.normalizedHoldWidths > 0 ? `${summary.normalizedHoldWidths} 条长押的终点宽度与起点不同，已按起点宽度处理。` : "",
      summary.demotedOffCenterLongTails > 0 ? `${summary.demotedOffCenterLongTails} 条长押的方向尾不在长押中心轨，已改为普通尾。` : "",
    ].filter((message) => message.length > 0);
    if (notices.length > 0) {
      showDialog(notices.map((notice) => `・${notice}`).join("\n"));
    }
  };

  const applyImportJsonText = () => {
    appLog("info", "editor.action", { action: "applyImportJsonText" });
    try {
      const parsed: unknown = JSON.parse(importJsonText);
      const summary = applyParsedGarupaChartJson(parsed);
      applyChartImportStatus("已应用 JSON 文本", summary);
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
    } catch (error) {
      const message = userFacingErrorMessage(error);
      showDialog(`导入谱面代码失败：\n${message}`, "error");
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

  const pushBlockingProgress = (operationId: string, percent: number, message: string) => {
    if (externalDownloadProgressIdRef.current === operationId) {
      externalDownloadProgressRef.current?.(Math.max(0, Math.min(99, percent)) / 100); return;
    }
    if (currentDownloadOperationIdRef.current !== operationId) {
      return;
    }
    const clampedPercent = Math.max(0, Math.min(99, Math.round(percent)));
    const previousLogs = downloadLogRef.current;
    const nextLogs = previousLogs[previousLogs.length - 1] === message
      ? previousLogs
      : [...previousLogs, message].slice(-2);
    downloadLogRef.current = nextLogs;
    setDownloadProgress({
      visible: true,
      blocking: true,
      percent: clampedPercent,
      message,
      logs: nextLogs,
    });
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
      showDialog("导入官方谱面失败：\nID 必须为正整数。", "error");
      return;
    }
    const chartId = Number.parseInt(chartIdText, 10);
    if (!Number.isFinite(chartId) || chartId < 1) {
      showDialog("导入官方谱面失败：\nID 必须为正整数。", "error");
      return;
    }

    const difficulty = requested?.difficulty ?? importOfficialChartDifficulty;
    const importOperationId = `official-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushImportProgress = (percent: number, message: string) =>
      pushBlockingProgress(importOperationId, percent, message);

    startDownloadProgress(importOperationId, "正在获取官方谱面数据…", requested ? { progress: requested.progress } : "panel");
    try {
      pushImportProgress(15, "正在请求官方谱面与歌曲信息…");
      // Only the official master carries MV seq; use it for manual imports too when startup loaded it.
      const snapshot = requested ? getOfficialMusicLibrary() : (() => { try { return getOfficialMusicLibrary(); } catch { return null; } })();
      const song = snapshot?.songs.find(song => song.id === chartId);
      if (requested && (!song || !song.available.includes(difficulty) || !snapshot?.metadata)) throw new Error("所选官方谱面不在本次启动曲库内");
      const payload = await fetchBestdoriOfficialChartImportPayload(chartId, OFFICIAL_CHART_DIFFICULTY_TO_API[difficulty],
        song && snapshot?.metadata ? { songInfo: song.info, bands: snapshot.metadata.bands, server: song.server } : undefined);
      if (song) { payload.metadata.title = song.title; payload.metadata.artist = song.artist; }
      pushImportProgress(42, "正在转换谱面结构…");
      const { chart: converted, warnings: conversionWarnings } = convertBmsToGarupaChartJson(payload.bms);
      const hasVisibleNote = hasVisiblePlayableNote(converted);
      if (!hasVisibleNote) {
        throw new Error("官方谱面解析成功，但未解析到可见音符。");
      }
      pushImportProgress(58, "正在准备当前工程媒体…");
      const bgmRef = await (async () => {
        const candidates = song && snapshot?.metadata?.sourceMedia
          ? snapshot.metadata.sourceMedia.audio[song.info.bgmId] ?? []
          : [{ server: payload.resources.server, logicalPath: payload.resources.audioLogicalPath, url: payload.resources.audioUrl }];
        const failures: string[] = [];
        for (const candidate of availableOfficialMedia(candidates)) {
          try {
            return await materializeBestdoriMediaInWorkspace({ server: candidate.server, purpose: "bgm",
              nativeId: candidate.logicalPath, logicalPath: candidate.logicalPath,
              title: payload.audioFileName, url: candidate.url });
          } catch (error) {
            failures.push(`${candidate.server}: ${userFacingErrorMessage(error)}`);
            appLog("warn", "official.audio-source-failed", { chartId, server: candidate.server, error });
          }
        }
        throw new Error(failures.length ? `官方音频下载失败：${failures.join("；")}` : "官方音频未收录在本次启动资源目录中");
      })();
      const coverRef = requested
        ? await (async () => {
            if (!song) throw new Error("所选官方谱面不在本次启动曲库内");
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
      pushImportProgress(82, "正在应用谱面与工程媒体…");
      const summary = applyParsedGarupaChartJson(converted, requested?.preserveForPlay ?? false);
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({
        ...current,
        bgm: bgmRef,
        cover: coverRef,
        mv: mvRef,
      }));
      setAudioFileName(payload.audioFileName);
      setAudioDurationSec(0);
      pushImportProgress(92, "正在写入谱面元信息…");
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
      completeDownloadProgress("官方谱面导入完成。");
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
      return true;
    } catch (error) {
      await resourceManager.reconcileCurrentChartMedia(chartMediaResources);
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`官方谱面导入失败：${message}`, 900);
      showDialog(`导入官方谱面失败：\n${message}`, "error");
      return false;
    } finally {
      if (currentDownloadOperationIdRef.current === importOperationId) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
      }
    }
  };

  const applyImportOfficialChart = () => loadOfficialChart();

  const applyImportCommunityChart = async (requestedId?: string, preserveForPlay = false,
    presentation: DownloadProgressPresentation = "panel"): Promise<boolean> => {
    appLog("info", "editor.action", { action: "applyImportCommunityChart" });
    const postIdText = (requestedId ?? importCommunityPostId).trim();
    if (!/^\d+$/.test(postIdText)) {
      showDialog("社区谱面导入失败：谱面 ID 必须为正整数。", "error");
      return false;
    }
    const postId = Number.parseInt(postIdText, 10);
    if (!Number.isSafeInteger(postId) || postId < 1) {
      showDialog("社区谱面导入失败：谱面 ID 必须为正整数。", "error");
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
    const pushImportProgress = (percent: number, message: string) =>
      pushBlockingProgress(importOperationId, percent, message);

    startDownloadProgress(importOperationId, "正在获取社区谱面数据…", presentation);
    try {
      pushImportProgress(12, "正在请求社区帖子详情…");
      const details = await fetchBestdoriCommunityPostDetails(postId);
      if (!details.result) {
        throw new Error(`社区帖子不存在或已删除（${details.code}）。`);
      }
      const post = details.post;
      if (!isBestdoriChartPost(post)) {
        throw new Error(`该帖子不是社区谱面（${post.categoryName}/${post.categoryId}）。`);
      }
      // The details parser requires the chart; only the list omits it.
      if (post.chart === undefined) throw new Error("社区帖子详情缺少谱面数据。");

      pushImportProgress(34, "正在转换谱面结构…");
      const converted = convertBestdoriV2ToGarupaChartJson(post.chart);
      const hasVisibleNote = hasVisiblePlayableNote(converted);
      if (!hasVisibleNote) {
        throw new Error("社区谱面解析成功，但未解析到可见音符。");
      }

      pushImportProgress(54, "正在解析社区歌曲媒体…");
      const songResources = await resolveBestdoriCommunitySongResourceUrls(post.song);

      const audioUrl = typeof songResources?.audioUrl === "string" ? songResources.audioUrl.trim() : "";
      const coverUrl = typeof songResources?.coverUrl === "string" ? songResources.coverUrl.trim() : "";
      // Bestdori assets install as registered Bestdori resources; osu! and LLSIF media come from
      // the community media hosts and install as workspace media, like test-server media.
      const installCommunityMedia = async (url: string, purpose: "bgm" | "cover", fileName: string) => {
        if (url.length === 0) return null;
        const hostScope = communitySongMediaHostScope(url);
        if (hostScope === null) throw new Error(`社区歌曲${purpose === "bgm" ? "音频" : "封面"}不属于已支持的资源源，不能保留裸URL。`);
        if (hostScope === "bestdori") {
          return materializeBestdoriMediaInWorkspace({ server: bestdoriServerFromUrl(url)!, purpose,
            nativeId: `community-${postId}-${purpose}`, title: fileName, url });
        }
        const bytes = new Uint8Array(await (await fetchBestdoriFileBlob(url, "application/octet-stream", "社区歌曲媒体", hostScope)).arrayBuffer());
        const mediaType = detectUserMediaType(bytes);
        if (!mediaType) throw new Error(`社区歌曲${purpose === "bgm" ? "音频" : "封面"}返回了不支持的媒体格式`);
        const installed = await resourceManager.importWorkspaceMedia({ purpose, bytes, fileName, mediaType });
        if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
        return installed.value.ref;
      };
      pushImportProgress(66, "正在安装社区歌曲媒体…");
      const bgmRef = await installCommunityMedia(audioUrl, "bgm", resolveFileNameFromUrl(audioUrl, `community-post-${postId}.mp3`));
      const coverRef = await installCommunityMedia(coverUrl, "cover", `community-post-${postId}-cover`);
      pushImportProgress(82, "正在应用谱面与工程媒体…");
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

      pushImportProgress(92, "正在写入谱面元信息…");
      // Bestdori has no full-length mark. Posts citing an official song take the master's
      // musicDataType; custom, llsif and osu songs are not full-length.
      const fullLength = post.song.type === "bandori" || post.song.type === "original"
        ? officialSongIsFullLength(post.song.id) : false;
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
      completeDownloadProgress("社区谱面导入完成。");
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
      return true;
    } catch (error) {
      await resourceManager.reconcileCurrentChartMedia(chartMediaResources);
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`社区谱面导入失败：${message}`, 900);
      showDialog(`社区谱面导入失败：${message}`, "error");
      return false;
    } finally {
      if (currentDownloadOperationIdRef.current === importOperationId) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
      }
    }
  };

  const loadChartForPlay = async (source: "bestdori" | "test", id: string,
    presentation: DownloadProgressPresentation = "panel"): Promise<boolean> => {
    if (source === "bestdori") return applyImportCommunityChart(id, true, presentation);
    const operationId = `test-chart-${Date.now()}`;
    const finish = startOperation("project.load-test-chart", { id });
    startDownloadProgress(operationId, "正在获取测试服谱面…", presentation);
    try {
      const { chart, item } = await fetchTestServerChart(id.trim());
      const converted = convertBestdoriV2ToGarupaChartJson(chart);
      if (!hasVisiblePlayableNote(converted)) throw new Error("测试服谱面没有可游玩的音符");
      const media = async (purpose: "bgm" | "cover") => {
        const url = item[purpose]?.url;
        if (typeof url !== "string" || !url) {
          if (purpose === "bgm") throw new Error("测试服谱面缺少歌曲音频");
          return null;
        }
        pushBlockingProgress(operationId, purpose === "bgm" ? 40 : 70, purpose === "bgm" ? "正在下载音频…" : "正在下载封面…");
        const bytes = await fetchTestServerMedia(url);
        const mediaType = detectUserMediaType(bytes);
        if (!mediaType) throw new Error(`测试服 ${purpose} 返回了不支持的媒体格式`);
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
      completeDownloadProgress("测试服谱面加载完成。"); finish(); return true;
    } catch (error) {
      const message = userFacingErrorMessage(error); finish(error);
      completeDownloadProgress(`测试服谱面加载失败：${message}`, 900);
      showDialog(`测试服谱面加载失败：${message}`, "error"); return false;
    } finally {
      if (currentDownloadOperationIdRef.current === operationId) {
        currentDownloadOperationIdRef.current = null; downloadScopeMapRef.current = new Map();
      }
    }
  };

  const applyUploadCommunityChart = async () => {
    if (rejectUnprojectableChart()) return;
    appLog("info", "editor.action", { action: "applyUploadCommunityChart" });
    const uploadOperationId = `upload-community-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushUploadProgress = (percent: number, message: string) =>
      pushBlockingProgress(uploadOperationId, percent, message);
    const progressByStage: Record<string, { percent: number; message: string }> = {
      "checking-login": { percent: 8, message: "正在校验 Bestdori 登录状态…" },
      "converting-chart": { percent: 28, message: "正在转换谱面结构…" },
      "resolving-audio": { percent: 42, message: "正在准备歌曲音频…" },
      "uploading-audio": { percent: 56, message: "正在上传歌曲音频…" },
      "resolving-cover": { percent: 68, message: "正在准备歌曲封面…" },
      "uploading-cover": { percent: 80, message: "正在上传歌曲封面…" },
      posting: { percent: 92, message: "正在发布社区谱面…" },
    };

    startDownloadProgress(uploadOperationId, "正在上传社区谱面…");
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      const coverFileBytes = await chartMediaLease.readBytes("cover");
      if (audioFileBytes === null || coverFileBytes === null) {
        throw new Error("社区谱面上传需要已安装的歌曲音频和封面资源。");
      }
      const parsedTags = uploadCommunityPostTags.length > 0 ? uploadCommunityPostTags : undefined;
      const result = await publishBestdoriCommunityChartFlow({
        garupaChartJson,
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
          const entry = progressByStage[stage];
          if (!entry) {
            return;
          }
          pushUploadProgress(entry.percent, entry.message);
        },
      });

      const svWarning = result.svDropped ? "（注意：SV 不支持，已在上传前转换时忽略）" : "";
      completeDownloadProgress("社区谱面上传完成。");
      showDialog(`社区谱面上传成功。\n${result.postUrl}${svWarning ? `\n${svWarning}` : ""}`);
      setIsExportJsonModalOpen(false);
    } catch (error) {
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`社区谱面上传失败：${message}`, 900);
      showDialog(`社区谱面上传失败：\n${message}`, "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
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
    const pushUploadProgress = (percent: number, message: string) =>
      pushBlockingProgress(uploadOperationId, percent, message);
    const progressByStage: Record<string, { percent: number; message: string }> = {
      "converting-chart": { percent: 25, message: "正在准备 Garupa 谱面 JSON…" },
      "resolving-audio": { percent: 45, message: "正在准备歌曲音频…" },
      "resolving-cover": { percent: 65, message: "正在准备歌曲封面…" },
      uploading: { percent: 90, message: "正在上传至 NotGarupa 服务器…" },
    };

    startDownloadProgress(uploadOperationId, "正在上传至 NotGarupa 服务器…");
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      const coverFileBytes = await chartMediaLease.readBytes("cover");
      if (audioFileBytes === null || coverFileBytes === null) {
        throw new Error("NotGarupa上传需要已安装的歌曲音频和封面资源。");
      }
      const illustBackgroundFileBytes = chartMediaResources.illustBackground === null
        ? null : await chartMediaLease.readBytes("illustBackground");
      const difficultyValue = Number(metadata.difficultyLevel);
      const resolvedDifficulty = Number.isFinite(difficultyValue) && difficultyValue >= 1
        ? Math.trunc(difficultyValue)
        : 1;
      const result = await uploadNotGarupaLevelFlow({
        garupaChartJson,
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
          const entry = progressByStage[stage];
          if (!entry) {
            return;
          }
          pushUploadProgress(entry.percent, entry.message);
        },
      });

      completeDownloadProgress("NotGarupa 服务器谱面上传完成。");
      showDialog(`NotGarupa 服务器上传成功。\nID: ${result.uid}\n${result.levelUrl}`);
      setIsExportJsonModalOpen(false);
    } catch (error) {
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`NotGarupa 服务器谱面上传失败：${message}`, 900);
      showDialog(`NotGarupa 服务器上传失败：\n${message}`, "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
      }
    }
  };

  const applyUploadTestServerChart = async () => {
    if (rejectUnprojectableChart()) return;
    appLog("info", "editor.action", { action: "applyUploadTestServerChart" });
    const uploadOperationId = `upload-test-server-chart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const pushUploadProgress = (percent: number, message: string) =>
      pushBlockingProgress(uploadOperationId, percent, message);
    const progressByStage: Record<string, { percent: number; message: string }> = {
      "converting-chart": { percent: 30, message: "正在转换谱面结构…" },
      "resolving-audio": { percent: 55, message: "正在准备歌曲音频…" },
      uploading: { percent: 90, message: "正在上传到测试服…" },
    };

    startDownloadProgress(uploadOperationId, "正在上传到测试服…");
    try {
      const audioFileBytes = await chartMediaLease.readBytes("bgm");
      if (audioFileBytes === null) {
        throw new Error("测试服上传需要已安装的歌曲音频资源。");
      }
      const difficultyValue = Number(metadata.difficultyLevel);
      const resolvedDifficulty = Number.isFinite(difficultyValue) && difficultyValue >= 0
        ? Math.trunc(difficultyValue)
        : undefined;
      const result = await uploadSonolusLevelFlow({
        garupaChartJson,
        metadata,
        audioFileBytes,
        audioFileName: resolveTrimmedString(audioFileName) || "song.mp3",
        audioMimeType: chartMediaLease.mediaTypes.bgm ?? "audio/mpeg",
        difficulty: resolvedDifficulty,
        lifetime: uploadTestLifetime,
        hidden: uploadTestHidden,
        onStage: (stage) => {
          const entry = progressByStage[stage];
          if (!entry) {
            return;
          }
          pushUploadProgress(entry.percent, entry.message);
        },
      });

      const svWarning = result.svDropped ? "\n注意：SV 不支持，已在上传前转换时忽略。" : "";
      completeDownloadProgress("测试服谱面上传完成。");
      const retention = `保留 ${uploadTestLifetime / 3600} 小时${uploadTestHidden ? "，已隐藏：在测试服搜索界面输入此 ID 游玩" : ""}`;
      showDialog(`测试服上传成功。\nID: ${result.uid}\n${retention}${svWarning}`);
    } catch (error) {
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`测试服谱面上传失败：${message}`, 900);
      showDialog(`测试服上传失败：\n${message}`, "error");
    } finally {
      if (currentDownloadOperationIdRef.current === uploadOperationId) {
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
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
      const parsed: unknown = JSON.parse(text);
      const summary = applyParsedGarupaChartJson(parsed);
      applyChartImportStatus(`已导入 ${file.name}`, summary);
      setImportJsonModalLevel("chart");
      setIsImportJsonModalOpen(false);
    } catch (error) {
      setImportJsonSelectedPath(previousSelectedPath);
      const message = userFacingErrorMessage(error);
      showDialog(`导入谱面失败：\n${message}`, "error");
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
      const parsed: unknown = JSON.parse(text);
      const converted = convertBestdoriV2ToGarupaChartJson(parsed);
      setImportJsonText(formatChartCode(JSON.stringify(converted)));
      setImportJsonModalLevel("chart");
    } catch (error) {
      setImportBestdoriV2SelectedPath(previousSelectedPath);
      const message = userFacingErrorMessage(error);
      showDialog(`Bestdori V2 导入失败：${message}`, "error");
    }
  };

  const openAppSettings = () => {
    setIsAppSettingsOpen(true);
  };

  const openSkinSettings = () => {
    setPendingSkinSelection(skinSelection);
    setIsSkinSettingsOpen(true);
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
    }).catch((error) => showDialog(`封面导入失败：${error instanceof Error ? error.message : String(error)}`, "error"));
  };

  const handleAudioUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("bgm", file).then((bgm) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, bgm }));
      setAudioFileName(file.name);
      setAudioDurationSec(0);
    }).catch((error) => showDialog(`音频导入失败：${error instanceof Error ? error.message : String(error)}`, "error"));
  };

  const handleMvUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("mv", file).then((mv) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, mv }));
    }).catch((error) => showDialog(`MV导入失败：${error instanceof Error ? error.message : String(error)}`, "error"));
  };

  const handleIllustBackgroundUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void importWorkspaceMedia("illust-background", file).then((illustBackground) => {
      setChartMediaResources((current: typeof chartMediaResources) => Object.freeze({ ...current, illustBackground }));
    }).catch((error) => showDialog(`自定义背景导入失败：${error instanceof Error ? error.message : String(error)}`, "error"));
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
      showDialog(`歌曲信息保存失败：${error instanceof Error ? error.message : String(error)}`, "error");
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
        const message = userFacingErrorMessage(error);
        showDialog(`窗口分辨率设置失败：\n${message}`, "error");
      }
    }
  };
  applyWindowPresetRef.current = applyWindowPresetById;

  const applyBestdoriSkinSelection = async (
    selection: SkinSelection,
    persist: boolean,
  ) => {
    const initialNormalized = normalizeSkinSelection(selection);
    const finishSkin = startOperation("editor.skin.apply", { selection: initialNormalized });
    const sequence = skinApplySeqRef.current + 1;
    skinApplySeqRef.current = sequence;
    const downloadOperationId = `skin-resource-${sequence}`;

    setIsSkinApplying(true);
    startDownloadProgress(downloadOperationId, "正在准备资源快照…");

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
          error: userFacingErrorMessage(primaryError),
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
      setPendingSkinSelection(normalized);
      // A fallback only changes what is shown; the saved selection stays and loads again on the next start.
      setUnloadedSavedSkinSelection(fellBackToDefault ? initialNormalized : null);
      await previousApplied?.dispose();

      void persist;

      finishSkin(undefined, fellBackToDefault ? { fallbackToDefault: true } : undefined);
      completeDownloadProgress(fellBackToDefault ? "已暂时使用默认皮肤。" : "资源下载完成。");
      if (fellBackToDefault) {
        showDialog("无法加载上次保存的皮肤，已临时切换为默认皮肤。", "warning");
      }
    } catch (error) {
      if (skinApplySeqRef.current !== sequence) {
        finishSkin(undefined, { superseded: true });
        return;
      }
      const message = userFacingErrorMessage(error);
      completeDownloadProgress(`下载失败：${message}`, 900);
      finishSkin(error instanceof ResourceFailureError ? error.failure : error);
      showDialog(`皮肤下载失败：\n${message}`, "error");
    } finally {
      if (skinApplySeqRef.current === sequence) {
        setIsSkinApplying(false);
        currentDownloadOperationIdRef.current = null;
        downloadScopeMapRef.current = new Map();
      }
    }
  };

  useEffect(() => {
    applyBestdoriSkinSelectionRef.current = applyBestdoriSkinSelection;
  }, [applyBestdoriSkinSelection, applyBestdoriSkinSelectionRef]);



  return {
    garupaChartJson,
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
    exportBestdoriV2ToFile,
    undoLastNote,
    redoLastNote,
    clearAllNotes,
    downloadJson,
    triggerJsonImport,
    triggerBestdoriV2Import,
    handleJsonImport,
    handleBestdoriV2Import,
    openAppSettings,
    openSkinSettings,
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

