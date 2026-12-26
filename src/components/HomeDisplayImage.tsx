import { usePreparationPending } from "./PagePreparation";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import button from "../data/originalHomeDisplayButton.json";
import {
  deleteCustomCard,
  listCustomCards,
  resolveDisplayImageRef,
  selectDisplayCard,
  selectLightBackgroundCard,
  setCardActiveVariant,
  type StoredCustomCard,
} from "../cards/cardLibrary";
import type { CardVariant } from "../cards/manifest";
import type { CardSelectionPreferences } from "../app/editorSettingsSnapshot";
import { appLog } from "../logging/applicationLogger";
import { useApplicationResourceManager, useApplicationResourceUrl } from "../resources/applicationResourceContext";
import { ResourceFailureError, type ResourceConsumerLease } from "../resources/contracts";
import { normalizeSourcePng } from "../resources/normalizeImagePng";
import { OriginalButton } from "./OriginalUi";
import { useUiViewport } from "./useUiViewport";
import { ORIGINAL_PORTRAIT_HEIGHT, PORTRAIT_LEFT } from "./originalPortraitLayout";
import { OverlayDialogModal } from "./OverlayDialogModal";
import { useStartupReadiness } from "../app/startupReadiness";
import { describeFailure } from "../services/userFacingError";
import { CardLibraryModal } from "./cards/CardLibraryModal";
import { OfficialCardImportModal } from "./cards/OfficialCardImportModal";
import { CardEditorModal } from "./cards/CardEditorModal";

export interface HomeDisplayImageProps {
  readonly cardPreferences?: CardSelectionPreferences;
  readonly onCardPreferencesChange?: (next: CardSelectionPreferences) => void;
}

/** Original Home edit sprite, mounted at the mode-change button's LeftTop anchor.
 * Opens the local card library (`卡牌库`), while keeping `使用本地图片` intact. */
export function HomeDisplayImage({
  cardPreferences,
  onCardPreferencesChange,
}: HomeDisplayImageProps = {}) {
  const manager = useApplicationResourceManager();
  const buttonImage = useApplicationResourceUrl("ui.home.display-button");
  const viewport = useUiViewport();
  const input = useRef<HTMLInputElement>(null);
  const [localPrefs, setLocalPrefs] = useState<CardSelectionPreferences>({});
  const prefs = cardPreferences ?? localPrefs;
  const updatePrefs = useCallback((next: CardSelectionPreferences) => {
    setLocalPrefs(next);
    onCardPreferencesChange?.(next);
  }, [onCardPreferencesChange]);

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [officialImportOpen, setOfficialImportOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<StoredCustomCard | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "warning" | "error"; message: string } | null>(null);
  const [cards, setCards] = useState<StoredCustomCard[]>([]);
  const [revision, setRevision] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useStartupReadiness("home-image", url !== null, error);
  usePreparationPending(url === null, error);
  const displayedLease = useRef<ResourceConsumerLease | null>(null);

  const reloadCards = useCallback(async () => {
    try {
      const next = await listCustomCards(manager);
      setCards(next);
    } catch (cause) {
      appLog("error", "home.card-library.load-failed", { cause });
      setError(describeFailure("卡牌库读取失败", cause, "dialog"));
    }
  }, [manager]);

  useEffect(() => () => { void displayedLease.current?.release(); displayedLease.current = null; }, []);

  useEffect(() => {
    if (!libraryOpen) return;
    void reloadCards();
  }, [libraryOpen, reloadCards]);

  useEffect(() => {
    let active = true;
    let lease: ResourceConsumerLease | undefined;
    const reference = resolveDisplayImageRef(manager, prefs);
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
  }, [manager, prefs.displayCardId, revision]);

  const replace = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy(true); setError(null);
    try {
      const decoded = await createImageBitmap(file);
      decoded.close();
      const png = await normalizeSourcePng(new Uint8Array(await file.arrayBuffer()), "display image", null);
      const installed = await manager.setDisplayImage(png);
      if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
      // Switch back to the independent local display image without removing any cards.
      const nextPrefs = await selectDisplayCard(manager, null, prefs);
      updatePrefs(nextPrefs);
      setRevision(value => value + 1);
    } catch (cause) {
      appLog("error", "home.display-image.replace-failed", { cause });
      setError("展示图片更换失败，请检查图片格式后重试。");
    } finally { setBusy(false); }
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

  const handleSwitchVariant = (cardId: string, variant: CardVariant) =>
    void runCardAction(async () => {
      const result = await setCardActiveVariant(manager, cardId, variant, prefs);
      updatePrefs(result.prefs);
    }, "切换特训形态失败");

  const handleToggleDisplayCard = (cardId: string) =>
    void runCardAction(async () => {
      const target = prefs.displayCardId === cardId ? null : cardId;
      const nextPrefs = await selectDisplayCard(manager, target, prefs);
      updatePrefs(nextPrefs);
    }, "更新展示图片失败");

  const handleToggleLightBackgroundCard = (cardId: string) =>
    void runCardAction(async () => {
      const target = prefs.lightBackgroundCardId === cardId ? null : cardId;
      const nextPrefs = await selectLightBackgroundCard(manager, target, prefs);
      updatePrefs(nextPrefs);
    }, "更新轻量背景失败");

  const handleDeleteCard = (cardId: string) =>
    void runCardAction(async () => {
      const result = await deleteCustomCard(manager, cardId, prefs);
      updatePrefs(result.prefs);
    }, "删除卡牌失败");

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
      onClick={() => setLibraryOpen(true)} style={{ position: "absolute", padding: 0, minWidth: 0, minHeight: 0,
        left: `calc(${originX} + ${left + button.center.x - button.width / 2}px)`,
        top: `calc(${originY} + ${top + button.center.y - button.height / 2}px)`, width: button.width, height: button.height }} />
    <input ref={input} type="file" accept="image/*" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ""; void replace(file);
    }} />
    <CardLibraryModal
      open={libraryOpen}
      cards={cards}
      prefs={prefs}
      busy={busy}
      officialImportAvailable={isTauri()}
      onClose={() => setLibraryOpen(false)}
      onUseLocalImage={() => input.current?.click()}
      onOpenCreateCard={() => { setEditingCard(null); setEditorOpen(true); }}
      onOpenOfficialImport={() => setOfficialImportOpen(true)}
      onEditCard={(card) => { setEditingCard(card); setEditorOpen(true); }}
      onSwitchVariant={handleSwitchVariant}
      onToggleDisplayCard={handleToggleDisplayCard}
      onToggleLightBackgroundCard={handleToggleLightBackgroundCard}
      onDeleteCard={handleDeleteCard}
    />
    <CardEditorModal
      open={editorOpen}
      editingCard={editingCard}
      prefs={prefs}
      onClose={() => { setEditorOpen(false); setEditingCard(null); }}
      onSaved={(_saved, nextPrefs) => {
        updatePrefs(nextPrefs);
        setEditorOpen(false);
        setEditingCard(null);
        void reloadCards();
        setRevision(value => value + 1);
      }}
    />
    <OfficialCardImportModal
      open={officialImportOpen}
      prefs={prefs}
      onClose={() => setOfficialImportOpen(false)}
      onImported={(nextPrefs, feedback) => {
        updatePrefs(nextPrefs);
        setOfficialImportOpen(false);
        void reloadCards();
        setRevision(value => value + 1);
        setNotice(feedback);
      }}
    />
    <OverlayDialogModal dialog={notice ?? (error ? { tone: "error", message: error } : null)}
      onConfirm={() => { setNotice(null); setError(null); }} onCancel={() => { setNotice(null); setError(null); }} />
  </>;
}
