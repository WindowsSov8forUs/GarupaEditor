import { usePreparationPending } from "./PagePreparation";
import { useEffect, useRef, useState } from "react";
import button from "../data/originalHomeDisplayButton.json";
import { resolveDisplayImageRef } from "../cards/cardLibrary";
import type { CardSelectionPreferences } from "../app/editorSettingsSnapshot";
import { useStartupReadiness } from "../app/startupReadiness";
import { appLog } from "../logging/applicationLogger";
import { useApplicationResourceManager, useApplicationResourceUrl } from "../resources/applicationResourceContext";
import { ResourceFailureError, type ResourceConsumerLease } from "../resources/contracts";
import { describeFailure } from "../services/userFacingError";
import { ORIGINAL_PORTRAIT_HEIGHT, PORTRAIT_LEFT } from "./originalPortraitLayout";
import { OriginalButton } from "./OriginalUi";
import { OverlayDialogModal } from "./OverlayDialogModal";
import { useUiViewport } from "./useUiViewport";

export interface HomeDisplayImageProps {
  readonly cardPreferences: CardSelectionPreferences;
  readonly portraitRevision: number;
  readonly busy: boolean;
  readonly onOpenCardLibrary: () => void;
}

/** Original Home edit sprite, mounted at the mode-change button's LeftTop anchor.
 * Navigates to the full-page card library (`卡牌库`). */
export function HomeDisplayImage({
  cardPreferences,
  portraitRevision,
  busy,
  onOpenCardLibrary,
}: HomeDisplayImageProps) {
  const manager = useApplicationResourceManager();
  const buttonImage = useApplicationResourceUrl("ui.home.display-button");
  const viewport = useUiViewport();
  const displayedLease = useRef<ResourceConsumerLease | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  useStartupReadiness("home-image", url.length > 0, error);
  usePreparationPending(url.length === 0, error);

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
  }, [manager, cardPreferences.displayCardId, portraitRevision]);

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
      onClick={onOpenCardLibrary} style={{ position: "absolute", padding: 0, minWidth: 0, minHeight: 0,
        left: `calc(${originX} + ${left + button.center.x - button.width / 2}px)`,
        top: `calc(${originY} + ${top + button.center.y - button.height / 2}px)`, width: button.width, height: button.height }} />
    <OverlayDialogModal dialog={error ? { tone: "error", message: error } : null}
      onConfirm={() => setError(null)} onCancel={() => setError(null)} />
  </>;
}
