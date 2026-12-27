import { usePreparationPending } from "./PagePreparation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import button from "../data/originalHomeDisplayButton.json";
import {
  deleteCustomCard,
  exportCustomCardArchiveNatively,
  listCustomCards,
  resolveDisplayImageRef,
  saveCustomCard,
  selectDisplayCard,
  selectLightBackgroundCard,
  setCardActiveVariant,
  type BrokenCustomCard,
  type CustomCardListResult,
  type StoredCustomCard,
} from "../cards/cardLibrary";
import {
  formatBatchImportSummary,
  formatSingleCardImportError,
  formatWholeZipOutcome,
  sanitizeCardExportFileName,
  type BatchImportFailureItem,
} from "../cards/cardBatchImport";
import { formatCardDisplayName } from "../cards/cardDisplayMeta";
import { formatCustomCardError, type FormattedCustomCardOutcome } from "../cards/errors";
import { extractGccardsFromZip, readGccardArchive, writeGccardArchive } from "../cards/gccardArchive";
import { generateCardId, type CardVariant, type CustomCardManifest } from "../cards/manifest";
import type { CardSelectionPreferences } from "../app/editorSettingsSnapshot";
import { isMobileRuntime, saveStagedFileToDevice } from "../app/mobileRuntime";
import { useStartupReadiness } from "../app/startupReadiness";
import { appLog } from "../logging/applicationLogger";
import { useApplicationResourceManager, useApplicationResourceUrl } from "../resources/applicationResourceContext";
import { ResourceFailureError, type ResourceConsumerLease } from "../resources/contracts";
import { customCardResourceRef } from "../resources/displayImage";
import { normalizeSourcePng } from "../resources/normalizeImagePng";
import { describeFailure } from "../services/userFacingError";
import { ORIGINAL_PORTRAIT_HEIGHT, PORTRAIT_LEFT } from "./originalPortraitLayout";
import { OriginalButton } from "./OriginalUi";
import { OverlayDialogModal } from "./OverlayDialogModal";
import { useUiViewport } from "./useUiViewport";
import { CardBatchImportResultModal } from "./cards/CardBatchImportResultModal";
import { CardConflictDialog, type CardConflictResolution } from "./cards/CardConflictDialog";
import { CardEditorModal } from "./cards/CardEditorModal";
import { CardLibraryModal } from "./cards/CardLibraryModal";
import { OfficialCardImportModal } from "./cards/OfficialCardImportModal";

export interface HomeDisplayImageProps {
  readonly cardPreferences: CardSelectionPreferences;
  readonly onCardPreferencesChange: (next: CardSelectionPreferences) => void;
}

interface PendingImportCandidate {
  readonly fileName: string;
  readonly manifest: CustomCardManifest;
  readonly media: Readonly<Record<string, Uint8Array>>;
}

const LIBRARY_READ_FAILED_MESSAGE =
  "无法读取本地卡牌库。\n请检查存储目录或磁盘状态后重试。";
const LIBRARY_READ_ABORT_MESSAGE =
  "无法读取本地卡牌库，为避免覆盖已有卡牌，已中止导入。\n请检查存储目录或磁盘状态后重试。";

/** Original Home edit sprite, mounted at the mode-change button's LeftTop anchor.
 * Opens the local card library (`卡牌库`), while keeping `使用本地图片` intact. */
export function HomeDisplayImage({
  cardPreferences,
  onCardPreferencesChange,
}: HomeDisplayImageProps) {
  const manager = useApplicationResourceManager();
  const buttonImage = useApplicationResourceUrl("ui.home.display-button");
  const viewport = useUiViewport();
  const input = useRef<HTMLInputElement>(null);
  const cardFileInput = useRef<HTMLInputElement>(null);
  const displayedLease = useRef<ResourceConsumerLease | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; message: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [officialImportOpen, setOfficialImportOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<StoredCustomCard | null>(null);
  const [cards, setCards] = useState<StoredCustomCard[]>([]);
  const [brokenCards, setBrokenCards] = useState<BrokenCustomCard[]>([]);
  const [conflictPrompt, setConflictPrompt] = useState<{
    existingName: string;
    batchMode: boolean;
  } | null>(null);
  const conflictResolverRef = useRef<((result: { resolution: CardConflictResolution; applyRemaining: boolean }) => void) | null>(null);
  const [batchResult, setBatchResult] = useState<{
    summary: FormattedCustomCardOutcome;
    failures: readonly BatchImportFailureItem[];
  } | null>(null);

  useStartupReadiness("home-image", url.length > 0, error);
  usePreparationPending(url.length === 0, error);

  const reloadCards = useCallback(async (context: "browse" | "import" = "browse"): Promise<CustomCardListResult | null> => {
    if (context === "browse") setLibraryLoading(true);
    try {
      const result = await listCustomCards(manager);
      setCards(result.cards);
      setBrokenCards(result.broken);
      return result;
    } catch (cause) {
      appLog("error", "home.card-library.list-failed", { cause });
      setNotice({
        tone: "error",
        message: context === "import" ? LIBRARY_READ_ABORT_MESSAGE : LIBRARY_READ_FAILED_MESSAGE,
      });
      return null;
    } finally {
      if (context === "browse") setLibraryLoading(false);
    }
  }, [manager]);

  useEffect(() => {
    if (!libraryOpen) return;
    void reloadCards();
  }, [libraryOpen, reloadCards]);

  useEffect(() => () => { void displayedLease.current?.release(); displayedLease.current = null; }, []);
  useEffect(() => {
    let active = true;
    let lease: ResourceConsumerLease | undefined;
    const reference = resolveDisplayImageRef(manager, cardPreferences);
    void (async () => {
      const snapshot = await manager.createSnapshotFromRefs({ display: reference });
      if (snapshot.status === "rejected") throw new ResourceFailureError(snapshot.failure);
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") throw new ResourceFailureError(acquired.failure);
      lease = acquired.value;
      if (!active) { await lease.release(); return; }
      const files = lease.listFiles("display");
      if (files.length !== 1) throw new Error("展示图片资源必须包含一张图片。");
      const image = await lease.openObjectUrl("display", files[0]!.logicalPath);
      const decoded = new Image(); decoded.src = image; await decoded.decode();
      if (active) {
        const previous = displayedLease.current;
        displayedLease.current = lease;
        setUrl(image);
        void previous?.release();
      } else await lease.release();
    })().catch(cause => {
      if (lease && displayedLease.current !== lease) void lease.release();
      appLog("error", "home.display-image.load-failed", { cause });
      if (active) setError(describeFailure("首页展示图片加载失败", cause, "dialog"));
    });
    return () => { active = false; };
  }, [manager, cardPreferences.displayCardId, revision]);

  const askConflict = (existingName: string, batchMode: boolean) =>
    new Promise<{ resolution: CardConflictResolution; applyRemaining: boolean }>((resolve) => {
      conflictResolverRef.current = resolve;
      setConflictPrompt({ existingName, batchMode });
    });

  const replace = async (file: File | undefined) => {
    if (!file || busy) return;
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
      setRevision(value => value + 1);
    } catch (cause) {
      appLog("error", "home.display-image.replace-failed", { cause });
      setError("展示图片更换失败，请检查图片格式后重试。");
    } finally { setBusy(false); }
  };

  const handleImportCardFiles = async (fileList: FileList | null) => {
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
            // Single-card conflict cancel exits silently without a batch skip summary.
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
      setRevision(value => value + 1);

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
  };

  const handleExportCard = async (card: StoredCustomCard) => {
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
      appLog("error", "home.card-library.export-failed", { cause });
      setNotice({ tone: "error", message: formatCustomCardError(cause, "export_failed").message });
    } finally {
      setBusy(false);
    }
  };

  const runCardAction = async (work: () => Promise<void>, label: string) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await work();
      await reloadCards();
      setRevision(value => value + 1);
    } catch (cause) {
      appLog("error", "home.card-library.action-failed", { label, cause });
      setError(describeFailure(label, cause, "dialog"));
    } finally { setBusy(false); }
  };

  const left = viewport.safeInsets.left / viewport.scale;
  const top = viewport.safeInsets.top / viewport.scale;
  const originX = `calc(var(--ui-page-window-center-x) - ${viewport.width / viewport.scale / 2}px)`;
  const originY = `calc(var(--ui-page-window-center-y) - ${viewport.height / viewport.scale / 2}px)`;
  return <>
    {url && <img src={url} alt="自定义展示图片" draggable={false} style={{ position: "absolute", display: "block",
      left: `calc(var(--ui-page-window-center-x) + ${PORTRAIT_LEFT}px)`,
      top: `calc(var(--ui-page-window-center-y) - ${ORIGINAL_PORTRAIT_HEIGHT / 2}px)`,
      height: ORIGINAL_PORTRAIT_HEIGHT, width: "auto", maxWidth: "none", pointerEvents: "none" }} />}
    <OriginalButton surfaceImage={buttonImage} aria-label="更换展示图片" title="更换展示图片" disabled={busy}
      clickSEType={button.clickSEType} enableDoubleTap={!!button.enableDoubleTap} longPressJudgementTime={button.longPressJudgementTime}
      onClick={() => { setLibraryLoading(true); setLibraryOpen(true); }} style={{ position: "absolute", padding: 0, minWidth: 0, minHeight: 0,
        left: `calc(${originX} + ${left + button.center.x - button.width / 2}px)`,
        top: `calc(${originY} + ${top + button.center.y - button.height / 2}px)`, width: button.width, height: button.height }} />
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden disabled={busy}
      onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void replace(file); }} />
    <input ref={cardFileInput} type="file" accept=".gccard,.zip" multiple hidden disabled={busy}
      onChange={event => { const list = event.currentTarget.files; void handleImportCardFiles(list); event.currentTarget.value = ""; }} />
    {createPortal(<>
      <CardLibraryModal
        open={libraryOpen}
        cards={cards}
        brokenCards={brokenCards}
        prefs={cardPreferences}
        busy={busy}
        loading={libraryLoading}
        officialImportAvailable={isTauri()}
        onClose={() => setLibraryOpen(false)}
        onUseLocalImage={() => input.current?.click()}
        onOpenCreateCard={() => { setEditingCard(null); setEditorOpen(true); }}
        onOpenOfficialImport={() => setOfficialImportOpen(true)}
        onImportFiles={() => cardFileInput.current?.click()}
        onSwitchVariant={(cardId, variant: CardVariant) => void runCardAction(async () => {
          const result = await setCardActiveVariant(manager, cardId, variant, cardPreferences);
          onCardPreferencesChange(result.prefs);
        }, "切换特训形态失败")}
        onToggleDisplayCard={(cardId) => void runCardAction(async () => {
          const target = cardPreferences.displayCardId === cardId ? null : cardId;
          const nextPrefs = await selectDisplayCard(manager, target, cardPreferences);
          onCardPreferencesChange(nextPrefs);
        }, "更新展示图片失败")}
        onToggleLightBackgroundCard={(cardId) => void runCardAction(async () => {
          const target = cardPreferences.lightBackgroundCardId === cardId ? null : cardId;
          const nextPrefs = await selectLightBackgroundCard(manager, target, cardPreferences);
          onCardPreferencesChange(nextPrefs);
        }, "更新轻量背景失败")}
        onEditCard={(card) => { setEditingCard(card); setEditorOpen(true); }}
        onExportCard={(card) => void handleExportCard(card)}
        onDeleteCard={(cardId) => void runCardAction(async () => {
          const result = await deleteCustomCard(manager, cardId, cardPreferences);
          onCardPreferencesChange(result.prefs);
        }, "删除卡牌失败")}
      />
      <CardEditorModal
        open={editorOpen}
        editingCard={editingCard}
        prefs={cardPreferences}
        onClose={() => { setEditorOpen(false); setEditingCard(null); }}
        onSaved={(_saved, nextPrefs) => {
          onCardPreferencesChange(nextPrefs);
          setEditorOpen(false);
          setEditingCard(null);
          void reloadCards();
          setRevision(value => value + 1);
        }}
      />
      <OfficialCardImportModal
        open={officialImportOpen}
        prefs={cardPreferences}
        onClose={() => setOfficialImportOpen(false)}
        onBeforeImportCheck={() => reloadCards("import")}
        onLibraryChanged={(nextPrefs, feedback) => {
          onCardPreferencesChange(nextPrefs);
          void reloadCards();
          setRevision(value => value + 1);
          setNotice(feedback);
        }}
      />
      <CardConflictDialog
        open={conflictPrompt !== null}
        existingCardName={conflictPrompt?.existingName ?? ""}
        batchMode={conflictPrompt?.batchMode ?? false}
        onResolve={(resolution, applyRemaining) => {
          setConflictPrompt(null);
          const resolver = conflictResolverRef.current;
          conflictResolverRef.current = null;
          resolver?.({ resolution, applyRemaining });
        }}
      />
      <CardBatchImportResultModal
        open={batchResult !== null}
        summary={batchResult?.summary ?? null}
        failures={batchResult?.failures ?? []}
        onClose={() => setBatchResult(null)}
      />
    </>, document.body)}
    <OverlayDialogModal dialog={notice ?? (error ? { tone: "error", message: error } : null)}
      onConfirm={() => { setNotice(null); setError(null); }} onCancel={() => { setNotice(null); setError(null); }} />
  </>;
}
