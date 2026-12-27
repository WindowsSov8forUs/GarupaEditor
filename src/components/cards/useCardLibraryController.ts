import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  deleteCustomCard,
  exportCustomCardArchiveNatively,
  listCustomCards,
  saveCustomCard,
  selectDisplayCard,
  selectLightBackgroundCard,
  setCardActiveVariant,
  type BrokenCustomCard,
  type CustomCardListResult,
  type StoredCustomCard,
} from "../../cards/cardLibrary";
import {
  formatBatchImportSummary,
  formatSingleCardImportError,
  formatWholeZipOutcome,
  sanitizeCardExportFileName,
  type BatchImportFailureItem,
} from "../../cards/cardBatchImport";
import {
  DEFAULT_MY_CARDS_FILTER,
  DEFAULT_OFFICIAL_CARDS_FILTER,
  filterAndSortMyCards,
  formatCardDisplayName,
  formatDeleteCardConfirmMessage,
  hasStandingTrim,
  type CardCategoryFilterState,
  type CardPageCategory,
} from "../../cards/cardDisplayMeta";
import { formatCustomCardError, type FormattedCustomCardOutcome } from "../../cards/errors";
import { extractGccardsFromZip, readGccardArchive, writeGccardArchive } from "../../cards/gccardArchive";
import { generateCardId, type CardVariant, type CustomCardManifest } from "../../cards/manifest";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { isMobileRuntime, saveStagedFileToDevice } from "../../app/mobileRuntime";
import { appLog } from "../../logging/applicationLogger";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { ResourceFailureError } from "../../resources/contracts";
import { customCardResourceRef } from "../../resources/displayImage";
import { normalizeSourcePng } from "../../resources/normalizeImagePng";
import { describeFailure } from "../../services/userFacingError";
import type { CardConflictResolution } from "./CardConflictDialog";

interface PendingImportCandidate {
  readonly fileName: string;
  readonly manifest: CustomCardManifest;
  readonly media: Readonly<Record<string, Uint8Array>>;
}

export type SelectedCardTarget =
  | { readonly kind: "mine"; readonly cardId: string }
  | { readonly kind: "official"; readonly situationId: number };

const LIBRARY_READ_FAILED_MESSAGE =
  "无法读取本地卡牌库。\n请检查存储目录或磁盘状态后重试。";
const LIBRARY_READ_ABORT_MESSAGE =
  "无法读取本地卡牌库，为避免覆盖已有卡牌，已中止导入。\n请检查存储目录或磁盘状态后重试。";

export const MISSING_STANDING_TRIM_MESSAGE =
  "当前形态没有透明立绘，无法设为首页与结算的展示图片。\n可先在编辑页补充透明立绘后再设置。";

export const LIGHT_BACKGROUND_CONFIRM_MESSAGE =
  "轻量背景仅在「轻量模式」的演出中显示，排练仍使用练习室背景。\n工程设有自定义背景，或非 HABAHIRO 谱面启用联动皮肤时不生效。";

export const SWITCH_WITHOUT_STANDING_TRIM_MESSAGE =
  "该形态没有透明立绘。\n切换后首页与结算将恢复为本地图片或默认图片，确定切换吗？";

export interface CardLibraryControllerOptions {
  readonly cardPreferences: CardSelectionPreferences;
  readonly onCardPreferencesChange: (next: CardSelectionPreferences) => void;
}

export function useCardLibraryController({
  cardPreferences,
  onCardPreferencesChange,
}: CardLibraryControllerOptions) {
  const manager = useApplicationResourceManager();
  const localImageInputRef = useRef<HTMLInputElement>(null);
  const cardFileInputRef = useRef<HTMLInputElement>(null);
  const hasRequestedLoadRef = useRef(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; message: string } | null>(null);
  const [portraitRevision, setPortraitRevision] = useState(0);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [cards, setCards] = useState<StoredCustomCard[]>([]);
  const [brokenCards, setBrokenCards] = useState<BrokenCustomCard[]>([]);

  const [category, setCategory] = useState<CardPageCategory>("mine");
  const [myFilter, setMyFilterState] = useState<CardCategoryFilterState>(DEFAULT_MY_CARDS_FILTER);
  const [officialFilter, setOfficialFilterState] = useState<CardCategoryFilterState>(DEFAULT_OFFICIAL_CARDS_FILTER);
  const [includeLimitBreak, setIncludeLimitBreak] = useState(false);
  const [myScrollTop, setMyScrollTop] = useState(0);
  const [officialScrollTop, setOfficialScrollTop] = useState(0);
  const [myScrollResetSeq, setMyScrollResetSeq] = useState(0);
  const [officialScrollResetSeq, setOfficialScrollResetSeq] = useState(0);

  const [selectedCard, setSelectedCard] = useState<SelectedCardTarget | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<StoredCustomCard | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<{
    existingName: string;
    batchMode: boolean;
  } | null>(null);
  const conflictResolverRef = useRef<((result: { resolution: CardConflictResolution; applyRemaining: boolean }) => void) | null>(null);
  const [batchResult, setBatchResult] = useState<{
    summary: FormattedCustomCardOutcome;
    failures: readonly BatchImportFailureItem[];
  } | null>(null);

  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const [deleteConfirmCardId, setDeleteConfirmCardId] = useState<string | null>(null);
  const [pendingSwitchVariant, setPendingSwitchVariant] = useState<{ cardId: string; variant: CardVariant } | null>(null);
  const [missingStandingNoticeOpen, setMissingStandingNoticeOpen] = useState(false);
  const [pendingLightBgCardId, setPendingLightBgCardId] = useState<string | null>(null);

  const reloadCards = useCallback(async (context: "browse" | "import" = "browse"): Promise<CustomCardListResult | null> => {
    if (context === "browse") setLibraryLoading(true);
    try {
      const result = await listCustomCards(manager);
      setCards(result.cards);
      setBrokenCards(result.broken);
      return result;
    } catch (cause) {
      appLog("error", "cards.library.list-failed", { cause });
      setNotice({
        tone: "error",
        message: context === "import" ? LIBRARY_READ_ABORT_MESSAGE : LIBRARY_READ_FAILED_MESSAGE,
      });
      return null;
    } finally {
      if (context === "browse") setLibraryLoading(false);
    }
  }, [manager]);

  const ensureLoaded = useCallback(() => {
    if (!hasRequestedLoadRef.current) {
      hasRequestedLoadRef.current = true;
      setLibraryLoading(true);
    }
    void reloadCards("browse");
  }, [reloadCards]);

  const setMyFilter = useCallback((next: CardCategoryFilterState) => {
    setMyFilterState((prev) => {
      if (prev.sortBy !== next.sortBy || prev.sortDirection !== next.sortDirection) {
        setMyScrollResetSeq((seq) => seq + 1);
        setMyScrollTop(0);
      }
      return next;
    });
  }, []);

  const setOfficialFilter = useCallback((next: CardCategoryFilterState) => {
    setOfficialFilterState((prev) => {
      if (prev.sortBy !== next.sortBy || prev.sortDirection !== next.sortDirection) {
        setOfficialScrollResetSeq((seq) => seq + 1);
        setOfficialScrollTop(0);
      }
      return next;
    });
  }, []);

  const filteredMyCards = useMemo(
    () => filterAndSortMyCards(cards, myFilter, cardPreferences),
    [cards, myFilter, cardPreferences],
  );

  useEffect(() => {
    if (!editingCard) return;
    const latest = cards.find((item) => item.cardId === editingCard.cardId);
    if (latest && latest !== editingCard) setEditingCard(latest);
  }, [cards, editingCard]);

  const askConflict = useCallback((existingName: string, batchMode: boolean) =>
    new Promise<{ resolution: CardConflictResolution; applyRemaining: boolean }>((resolve) => {
      conflictResolverRef.current = resolve;
      setConflictPrompt({ existingName, batchMode });
    }), []);

  const resolveConflict = useCallback((resolution: CardConflictResolution, applyRemaining: boolean) => {
    setConflictPrompt(null);
    const resolver = conflictResolverRef.current;
    conflictResolverRef.current = null;
    resolver?.({ resolution, applyRemaining });
  }, []);

  const replaceLocalImage = useCallback(async (file: File | undefined): Promise<boolean> => {
    if (!file || busy) return false;
    setBusy(true); setError(null);
    try {
      // Decode before publishing: a truncated image must not replace a working selection.
      const decoded = await createImageBitmap(file);
      decoded.close();
      const png = await normalizeSourcePng(new Uint8Array(await file.arrayBuffer()), file.name, null);
      const installed = await manager.setDisplayImage(png);
      if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
      if (cardPreferences.displayCardId) {
        const nextPrefs = await selectDisplayCard(manager, null, cardPreferences);
        onCardPreferencesChange(nextPrefs);
      }
      setPortraitRevision((value) => value + 1);
      return true;
    } catch (cause) {
      appLog("error", "home.display-image.replace-failed", { cause });
      setError("展示图片更换失败，请检查图片格式后重试。");
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, cardPreferences, manager, onCardPreferencesChange]);

  const handleImportCardFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || busy) return;
    const files = Array.from(fileList);
    setBusy(true); setError(null);
    try {
      // Abort import if reading the local library fails, preventing silent overwrite.
      const currentList = await reloadCards("import");
      if (currentList === null) return;

      const knownById = new Map<string, string>([
        ...currentList.cards.map((item): [string, string] => [item.cardId, formatCardDisplayName(item.manifest)]),
        ...currentList.broken.map((item): [string, string] => [item.cardId, ""]),
      ]);
      const candidates: PendingImportCandidate[] = [];
      const failures: BatchImportFailureItem[] = [];
      let singleOuterOutcome: { tone: "info" | "error"; message: string } | null = null;

      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".gccard")) {
          try {
            const parsed = await readGccardArchive(new Uint8Array(await file.arrayBuffer()));
            candidates.push({ fileName: file.name, manifest: parsed.manifest, media: parsed.media });
          } catch (cause) {
            const outcome = formatSingleCardImportError(cause);
            if (files.length === 1) singleOuterOutcome = { tone: outcome.tone, message: outcome.message };
            else failures.push({ fileName: file.name, message: outcome.message });
          }
        } else if (lower.endsWith(".zip")) {
          try {
            const entries = await extractGccardsFromZip(new Uint8Array(await file.arrayBuffer()));
            for (const entry of entries) {
              if (entry.ok) {
                candidates.push({ fileName: entry.entryPath, manifest: entry.manifest, media: entry.media });
              } else {
                failures.push({ fileName: entry.entryPath, message: entry.message });
              }
            }
          } catch (cause) {
            const outcome = formatWholeZipOutcome(cause);
            if (files.length === 1) singleOuterOutcome = { tone: outcome.tone, message: outcome.message };
            else failures.push({ fileName: file.name, message: outcome.message });
          }
        } else {
          const outcome = formatCustomCardError(undefined, "invalid_format");
          if (files.length === 1) singleOuterOutcome = { tone: outcome.tone, message: outcome.message };
          else failures.push({ fileName: file.name, message: outcome.message });
        }
      }

      if (singleOuterOutcome && candidates.length === 0 && failures.length === 0) {
        setNotice(singleOuterOutcome);
        return;
      }

      const batchMode = candidates.length > 1;
      const singleCandidate = files.length === 1 && candidates.length === 1 && failures.length === 0;
      let rememberedAction: CardConflictResolution | null = null;
      let currentPrefs = cardPreferences;
      let imported = 0;
      let skipped = 0;
      let lastImportedName: string | undefined;

      for (const candidate of candidates) {
        let targetManifest = candidate.manifest;
        const existingName = knownById.get(candidate.manifest.cardId);
        if (existingName !== undefined) {
          let action: CardConflictResolution | null = rememberedAction;
          if (!action) {
            const decision = await askConflict(existingName, batchMode);
            action = decision.resolution;
            if (decision.applyRemaining && action !== "cancel") rememberedAction = action;
          }
          if (action === "cancel" && singleCandidate) {
            return;
          }
          if (action === "cancel" || action === "skip") {
            skipped += 1;
            continue;
          }
          if (action === "save_as_new") {
            targetManifest = { ...candidate.manifest, cardId: generateCardId() };
          }
        }
        try {
          const saved = await saveCustomCard(manager, targetManifest, candidate.media, currentPrefs);
          currentPrefs = saved.prefs;
          lastImportedName = formatCardDisplayName(saved.card.manifest);
          knownById.set(saved.card.cardId, lastImportedName);
          imported += 1;
        } catch (cause) {
          failures.push({
            fileName: candidate.fileName,
            message: formatCustomCardError(cause, "save_failed").message,
          });
        }
      }

      onCardPreferencesChange(currentPrefs);
      await reloadCards();
      setPortraitRevision((value) => value + 1);

      const summary = formatBatchImportSummary({
        imported,
        skipped,
        failed: failures.length,
        singleCardName: lastImportedName,
      });
      if (failures.length === 0 && (imported + skipped) > 0) {
        setNotice({ tone: summary.tone, message: summary.message });
      } else if (imported + skipped + failures.length > 0) {
        setBatchResult({ summary, failures });
      }
    } finally {
      setBusy(false);
    }
  }, [askConflict, busy, cardPreferences, manager, onCardPreferencesChange, reloadCards]);

  const handleExportCard = useCallback(async (card: StoredCustomCard) => {
    if (busy) return;
    setBusy(true); setError(null);
    const fileName = sanitizeCardExportFileName(formatCardDisplayName(card.manifest));
    try {
      if (isTauri()) {
        const savedPath = await exportCustomCardArchiveNatively(
          card.manifest,
          fileName,
          (cmd, args) => invoke<string | null>(cmd, args),
        );
        if (savedPath !== null) {
          if (!isMobileRuntime()) {
            setNotice({ tone: "info", message: `卡牌已导出到 ${savedPath.replace(/\\/g, "/")}` });
          } else {
            const name = await saveStagedFileToDevice(savedPath, fileName, "application/octet-stream");
            if (name !== null) setNotice({ tone: "info", message: `卡牌已导出为 ${name}` });
          }
        }
      } else {
        const snapshot = await manager.createSnapshotFromRefs({ card: customCardResourceRef(card.cardId) });
        if (snapshot.status === "rejected") throw new ResourceFailureError(snapshot.failure);
        const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
        if (acquired.status === "rejected") throw new ResourceFailureError(acquired.failure);
        const lease = acquired.value;
        try {
          const media: Record<string, Uint8Array> = {};
          for (const file of lease.listFiles("card")) {
            if (!file.logicalPath.startsWith("media/")) continue;
            media[file.logicalPath.slice("media/".length)] = await lease.readBytes("card", file.logicalPath);
          }
          const archive = await writeGccardArchive(card.manifest, media);
          const blobUrl = URL.createObjectURL(new Blob([archive], { type: "application/octet-stream" }));
          const a = document.createElement("a");
          a.href = blobUrl;
          a.download = fileName;
          a.click();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
          setNotice({ tone: "info", message: `卡牌已导出为 ${fileName}` });
        } finally {
          await lease.release();
        }
      }
    } catch (cause) {
      appLog("error", "cards.library.export-failed", { cause });
      setNotice({ tone: "error", message: formatCustomCardError(cause, "export_failed").message });
    } finally {
      setBusy(false);
    }
  }, [busy, manager]);

  const runCardAction = useCallback(async (work: () => Promise<void>, label: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true); setError(null);
    try {
      await work();
      await reloadCards();
      setPortraitRevision((value) => value + 1);
      return true;
    } catch (cause) {
      appLog("error", "cards.library.action-failed", { label, cause });
      setError(describeFailure(label, cause, "dialog"));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, reloadCards]);

  const requestSwitchVariant = useCallback((card: StoredCustomCard, variant: CardVariant) => {
    if (variant === card.manifest.activeVariant) return;
    if (!card.manifest.variants[variant]) return;
    const isDisplay = cardPreferences.displayCardId === card.cardId;
    if (isDisplay && !hasStandingTrim(card.manifest, variant)) {
      setPendingSwitchVariant({ cardId: card.cardId, variant });
      return;
    }
    void runCardAction(async () => {
      const result = await setCardActiveVariant(manager, card.cardId, variant, cardPreferences);
      onCardPreferencesChange(result.prefs);
    }, "切换特训形态失败");
  }, [cardPreferences, manager, onCardPreferencesChange, runCardAction]);

  const confirmSwitchVariant = useCallback(() => {
    const target = pendingSwitchVariant;
    setPendingSwitchVariant(null);
    if (!target) return;
    void runCardAction(async () => {
      const result = await setCardActiveVariant(manager, target.cardId, target.variant, cardPreferences);
      onCardPreferencesChange(result.prefs);
    }, "切换特训形态失败");
  }, [cardPreferences, manager, onCardPreferencesChange, pendingSwitchVariant, runCardAction]);

  const requestToggleDisplayCard = useCallback((card: StoredCustomCard) => {
    const isDisplay = cardPreferences.displayCardId === card.cardId;
    if (!isDisplay && !hasStandingTrim(card.manifest, card.manifest.activeVariant)) {
      setMissingStandingNoticeOpen(true);
      return;
    }
    void runCardAction(async () => {
      const nextPrefs = await selectDisplayCard(manager, isDisplay ? null : card.cardId, cardPreferences);
      onCardPreferencesChange(nextPrefs);
    }, "更新展示图片失败");
  }, [cardPreferences, manager, onCardPreferencesChange, runCardAction]);

  const requestToggleLightBackgroundCard = useCallback((cardId: string) => {
    const isLightBg = cardPreferences.lightBackgroundCardId === cardId;
    if (!isLightBg) {
      setPendingLightBgCardId(cardId);
      return;
    }
    void runCardAction(async () => {
      const nextPrefs = await selectLightBackgroundCard(manager, null, cardPreferences);
      onCardPreferencesChange(nextPrefs);
    }, "更新轻量背景失败");
  }, [cardPreferences, manager, onCardPreferencesChange, runCardAction]);

  const confirmSelectLightBackground = useCallback(() => {
    const cardId = pendingLightBgCardId;
    setPendingLightBgCardId(null);
    if (!cardId) return;
    void runCardAction(async () => {
      const nextPrefs = await selectLightBackgroundCard(manager, cardId, cardPreferences);
      onCardPreferencesChange(nextPrefs);
    }, "更新轻量背景失败");
  }, [cardPreferences, manager, onCardPreferencesChange, pendingLightBgCardId, runCardAction]);

  const requestDeleteCard = useCallback((cardId: string) => {
    setDeleteConfirmCardId(cardId);
  }, []);

  const confirmDeleteCard = useCallback(async (): Promise<string | null> => {
    const cardId = deleteConfirmCardId;
    setDeleteConfirmCardId(null);
    if (!cardId) return null;
    const ok = await runCardAction(async () => {
      const result = await deleteCustomCard(manager, cardId, cardPreferences);
      onCardPreferencesChange(result.prefs);
    }, "删除卡牌失败");
    return ok ? cardId : null;
  }, [cardPreferences, deleteConfirmCardId, manager, onCardPreferencesChange, runCardAction]);

  const deleteConfirmMessage = useMemo(() => {
    if (!deleteConfirmCardId) return "";
    return formatDeleteCardConfirmMessage(
      cardPreferences.displayCardId === deleteConfirmCardId,
      cardPreferences.lightBackgroundCardId === deleteConfirmCardId,
    );
  }, [cardPreferences.displayCardId, cardPreferences.lightBackgroundCardId, deleteConfirmCardId]);

  const hasAnyModalOpen = filterDialogOpen || editorOpen
    || conflictPrompt !== null
    || batchResult !== null
    || deleteConfirmCardId !== null
    || pendingSwitchVariant !== null
    || missingStandingNoticeOpen
    || pendingLightBgCardId !== null
    || notice !== null
    || error !== null;

  return {
    cardPreferences,
    onCardPreferencesChange,
    busy,
    error,
    notice,
    clearDialog: useCallback(() => { setNotice(null); setError(null); }, []),
    setNotice,
    portraitRevision,
    libraryLoading,
    cards,
    brokenCards,
    filteredMyCards,
    category,
    setCategory,
    myFilter,
    setMyFilter,
    officialFilter,
    setOfficialFilter,
    includeLimitBreak,
    setIncludeLimitBreak,
    myScrollTop,
    setMyScrollTop,
    officialScrollTop,
    setOfficialScrollTop,
    myScrollResetSeq,
    officialScrollResetSeq,
    filterDialogOpen,
    openFilterDialog: useCallback(() => setFilterDialogOpen(true), []),
    closeFilterDialog: useCallback(() => setFilterDialogOpen(false), []),
    selectedCard,
    setSelectedCard,
    editorOpen,
    editingCard,
    openCreateCard: useCallback(() => { setEditingCard(null); setEditorOpen(true); }, []),
    openEditCard: useCallback((card: StoredCustomCard) => { setEditingCard(card); setEditorOpen(true); }, []),
    closeEditor: useCallback(() => { setEditorOpen(false); setEditingCard(null); }, []),
    handleEditorSaved: useCallback((_saved: StoredCustomCard, nextPrefs: CardSelectionPreferences) => {
      onCardPreferencesChange(nextPrefs);
      setEditorOpen(false);
      setEditingCard(null);
      void reloadCards();
      setPortraitRevision((value) => value + 1);
    }, [onCardPreferencesChange, reloadCards]),
    conflictPrompt,
    resolveConflict,
    batchResult,
    closeBatchResult: useCallback(() => setBatchResult(null), []),
    localImageInputRef,
    cardFileInputRef,
    openLocalImagePicker: useCallback(() => localImageInputRef.current?.click(), []),
    openCardFilePicker: useCallback(() => cardFileInputRef.current?.click(), []),
    replaceLocalImage,
    handleImportCardFiles,
    handleExportCard,
    requestSwitchVariant,
    pendingSwitchVariant,
    confirmSwitchVariant,
    cancelSwitchVariant: useCallback(() => setPendingSwitchVariant(null), []),
    requestToggleDisplayCard,
    missingStandingNoticeOpen,
    closeMissingStandingNotice: useCallback(() => setMissingStandingNoticeOpen(false), []),
    requestToggleLightBackgroundCard,
    pendingLightBgCardId,
    confirmSelectLightBackground,
    cancelSelectLightBackground: useCallback(() => setPendingLightBgCardId(null), []),
    requestDeleteCard,
    deleteConfirmCardId,
    deleteConfirmMessage,
    confirmDeleteCard,
    cancelDeleteCard: useCallback(() => setDeleteConfirmCardId(null), []),
    reloadCards,
    ensureLoaded,
    hasAnyModalOpen,
  };
}

export type CardLibraryController = ReturnType<typeof useCardLibraryController>;
