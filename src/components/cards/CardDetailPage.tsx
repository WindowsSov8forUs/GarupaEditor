import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useMemo } from "react";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import {
  formatCardDisplayName,
  getAttributeSprite,
  getCardTotalPower,
  getStarSprite,
  hasStandingTrim,
  isDualVariantCard,
  resolveBandName,
  resolveCharacterName,
} from "../../cards/cardDisplayMeta";
import type { StoredCustomCard } from "../../cards/cardLibrary";
import type { CardAttribute, CardBand, CardRarity, CardSkill, CardVariant } from "../../cards/manifest";
import { OFFICIAL_SERVER_LABELS } from "../../cards/officialCatalog";
import type { OfficialServer } from "../../services/officialMusicSources";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalRoundCaption } from "../OriginalSongDetailParts";
import { OriginalButton, OriginalSprite } from "../OriginalUi";
import { UiPageViewport } from "../UiViewport";
import { useUiViewport } from "../useUiViewport";
import { useCardMediaUrl } from "./useCardMediaUrl";
import { MISSING_STANDING_TRIM_MESSAGE } from "./useCardLibraryController";
import "./cardPages.css";

const SWIPE_THRESHOLD_PX = 15;
const SLIDE_DURATION_MS = 250;
const EXPAND_DURATION_MS = 433;
const SHRINK_DURATION_MS = 333;
const LETTERBOX_FADE_MS = 250;

export interface OfficialCardDetailPayload {
  readonly situationId: number;
  readonly title: string;
  readonly characterName: string;
  readonly band: CardBand;
  readonly rarity: CardRarity;
  readonly attribute: CardAttribute;
  readonly stats: { readonly performance: number; readonly technique: number; readonly visual: number };
  readonly skill?: CardSkill;
  readonly hasTraining: boolean;
  readonly activeVariant: CardVariant;
  readonly availableServers: readonly OfficialServer[];
  readonly sdResourceName?: string;
  readonly artUrl: string | null;
  readonly artLoading: boolean;
  readonly artError: boolean;
  readonly onRetryArt: () => void;
}

export interface CardDetailPageProps {
  readonly mode: "mine" | "official";
  readonly card?: StoredCustomCard;
  readonly official?: OfficialCardDetailPayload;
  readonly index: number;
  readonly total: number;
  readonly onNavigate: (delta: -1 | 1) => void;
  readonly prefs: CardSelectionPreferences;
  readonly busy: boolean;
  readonly onSwitchVariant?: (variant: CardVariant) => void;
  readonly onToggleDisplayCard?: () => void;
  readonly onToggleLightBackgroundCard?: () => void;
  readonly onEdit?: () => void;
  readonly onExport?: () => void;
  readonly onDelete?: () => void;
  readonly includeLimitBreak?: boolean;
  readonly onIncludeLimitBreakChange?: (next: boolean) => void;
  readonly onImportOfficial?: () => void;
  readonly officialImportDisabled?: boolean;
}

type DetailTab = "stats" | "cutin";
type ZoomPhase = "idle" | "expanding" | "expanded" | "shrinking";

export function CardDetailPage({
  mode,
  card,
  official,
  index,
  total,
  onNavigate,
  prefs,
  busy,
  onSwitchVariant,
  onToggleDisplayCard,
  onToggleLightBackgroundCard,
  onEdit,
  onExport,
  onDelete,
  includeLimitBreak = false,
  onIncludeLimitBreakChange,
  onImportOfficial,
  officialImportDisabled = false,
}: CardDetailPageProps) {
  const manager = useApplicationResourceManager();
  const viewport = useUiViewport();
  const [activeTab, setActiveTab] = useState<DetailTab>("stats");
  const [playingVoice, setPlayingVoice] = useState(false);
  const [zoomPhase, setZoomPhase] = useState<ZoomPhase>("idle");
  const [slideDir, setSlideDir] = useState<-1 | 1 | 0>(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const artFrameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const expandBackdropRef = useRef<HTMLDivElement>(null);
  const expandFrameRef = useRef<HTMLDivElement>(null);
  const swipeStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  const manifest = mode === "mine" ? card?.manifest : undefined;
  const activeVariant: CardVariant = mode === "mine"
    ? (manifest?.activeVariant ?? "normal")
    : (official?.activeVariant ?? "normal");
  const activeVisuals = manifest
    ? (manifest.variants[activeVariant] ?? manifest.variants.normal ?? manifest.variants.after_training)
    : undefined;

  const localArtUrl = useCardMediaUrl(mode === "mine" && card ? card.cardId : null, activeVisuals?.fullArt.sha256);
  const customBandUrl = useCardMediaUrl(
    mode === "mine" && card && manifest?.band.kind === "custom" && manifest.band.emblem ? card.cardId : null,
    manifest?.band.kind === "custom" ? manifest.band.emblem?.sha256 : null,
  );
  const voiceUrl = useCardMediaUrl(
    mode === "mine" && card ? card.cardId : null,
    manifest?.cutIn?.voice?.sha256,
  );

  const artUrl = mode === "mine" ? localArtUrl : (official?.artUrl ?? null);
  const artLoading = mode === "official" ? Boolean(official?.artLoading) : false;
  const artError = mode === "official" ? Boolean(official?.artError) : false;

  const title = mode === "mine" ? (manifest?.title ?? "") : (official?.title ?? "");
  const characterName = mode === "mine"
    ? (manifest ? resolveCharacterName(manifest.character) : "")
    : (official?.characterName ?? "");
  const band: CardBand = mode === "mine" && manifest ? manifest.band : (official?.band ?? { kind: "official", bandId: 1 });
  const bandName = resolveBandName(band);
  const officialBandLogoUrl = useMemo(() => {
    if (band.kind !== "official") return null;
    const slotMap = {
      1: "ui.field-band-logo.001",
      2: "ui.field-band-logo.002",
      3: "ui.field-band-logo.003",
      4: "ui.field-band-logo.004",
      5: "ui.field-band-logo.005",
      18: "ui.field-band-logo.018",
      21: "ui.field-band-logo.021",
      45: "ui.field-band-logo.045",
    } as const;
    const slot = slotMap[band.bandId as keyof typeof slotMap];
    if (!slot) return null;
    const resolved = manager.resolveBuiltinSlotUrl(slot);
    return resolved.status === "accepted" ? resolved.value : null;
  }, [band, manager]);
  const rarity: CardRarity = mode === "mine" && manifest ? manifest.rarity : (official?.rarity ?? 1);
  const attribute: CardAttribute = mode === "mine" && manifest ? manifest.attribute : (official?.attribute ?? "happy");
  const stats = mode === "mine" && manifest
    ? manifest.stats
    : (official?.stats ?? { performance: 0, technique: 0, visual: 0 });
  const totalPower = getCardTotalPower(stats);
  const skill = mode === "mine" ? manifest?.skill : official?.skill;
  const dualVariant = mode === "mine" && manifest ? isDualVariantCard(manifest) : Boolean(official?.hasTraining);
  const starSprite = getStarSprite(activeVariant);
  const attrSprite = getAttributeSprite(attribute);

  const isDisplay = mode === "mine" && card ? prefs.displayCardId === card.cardId : false;
  const isLightBg = mode === "mine" && card ? prefs.lightBackgroundCardId === card.cardId : false;
  const canSetDisplay = mode === "mine" && manifest ? hasStandingTrim(manifest, activeVariant) : false;

  const cardIdentityKey = mode === "mine" ? `mine:${card?.cardId ?? ""}` : `official:${official?.situationId ?? ""}`;
  const hasPrev = index > 0;
  const hasNext = index < total - 1;

  // Stop voice preview whenever card, tab, voice URL, or mount changes.
  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
      setPlayingVoice(false);
    };
  }, [cardIdentityKey, activeTab, voiceUrl]);

  // Reset zoom state if card identity changes unexpectedly.
  useEffect(() => {
    setZoomPhase("idle");
  }, [cardIdentityKey]);

  // Horizontal slide transition on prev/next navigation (0.25s OutCubic).
  useLayoutEffect(() => {
    if (slideDir === 0) return;
    const el = stageRef.current;
    if (!el) return;
    const offset = slideDir > 0 ? 48 : -48;
    el.animate(
      [
        { transform: `translateX(${offset}px)`, opacity: 0.65 },
        { transform: "translateX(0px)", opacity: 1 },
      ],
      { duration: SLIDE_DURATION_MS, easing: "cubic-bezier(0.215, 0.61, 0.355, 1)" },
    );
    setSlideDir(0);
  }, [cardIdentityKey, slideDir]);

  const computeTargetExpandRect = () => {
    const scale = viewport.scale;
    const width = 1334 * scale;
    const height = 1002 * scale;
    return {
      left: (viewport.width - width) / 2,
      top: (viewport.height - height) / 2 + 10.3 * scale,
      width,
      height,
    };
  };

  // Run expand (433ms, 0.335 -> 1.05 -> 1.0) and shrink (333ms) animations over the top bar.
  useLayoutEffect(() => {
    if (zoomPhase !== "expanding" && zoomPhase !== "shrinking") return;
    const frameEl = expandFrameRef.current;
    const backdropEl = expandBackdropRef.current;
    const srcRect = artFrameRef.current?.getBoundingClientRect();
    if (!frameEl || !backdropEl || !srcRect) {
      setZoomPhase(zoomPhase === "expanding" ? "expanded" : "idle");
      return;
    }
    const target = computeTargetExpandRect();
    const srcCx = srcRect.left + srcRect.width / 2;
    const srcCy = srcRect.top + srcRect.height / 2;
    const dstCx = target.left + target.width / 2;
    const dstCy = target.top + target.height / 2;
    const startDx = srcCx - dstCx;
    const startDy = srcCy - dstCy;
    const scaleX0 = srcRect.width / target.width;
    const scaleY0 = srcRect.height / target.height;
    const scale0 = Math.max(scaleX0, scaleY0);
    const dipScale = scale0 * (0.335 / 0.36);

    frameEl.style.left = `${target.left}px`;
    frameEl.style.top = `${target.top}px`;
    frameEl.style.width = `${target.width}px`;
    frameEl.style.height = `${target.height}px`;

    if (zoomPhase === "expanding") {
      backdropEl.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: LETTERBOX_FADE_MS, easing: "linear", fill: "forwards" },
      );
      const anim = frameEl.animate(
        [
          { transform: `translate(${startDx}px, ${startDy}px) scale(${scale0})`, borderRadius: "8px", offset: 0 },
          { transform: `translate(${startDx}px, ${startDy}px) scale(${scale0})`, borderRadius: "8px", offset: 16.67 / EXPAND_DURATION_MS },
          { transform: `translate(${startDx}px, ${startDy}px) scale(${dipScale})`, borderRadius: "6px", offset: 83.33 / EXPAND_DURATION_MS },
          { transform: "translate(0px, 0px) scale(1.05)", borderRadius: "0px", offset: 333.33 / EXPAND_DURATION_MS },
          { transform: "translate(0px, 0px) scale(1)", borderRadius: "0px", offset: 416.67 / EXPAND_DURATION_MS },
          { transform: "translate(0px, 0px) scale(1)", borderRadius: "0px", offset: 1 },
        ],
        { duration: EXPAND_DURATION_MS, easing: "linear", fill: "forwards" },
      );
      anim.onfinish = () => setZoomPhase("expanded");
      return () => anim.cancel();
    }

    backdropEl.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: LETTERBOX_FADE_MS, easing: "linear", fill: "forwards" },
    );
    const anim = frameEl.animate(
      [
        { transform: "translate(0px, 0px) scale(1)", borderRadius: "0px", offset: 0 },
        { transform: "translate(0px, 0px) scale(1.05)", borderRadius: "0px", offset: 83.33 / SHRINK_DURATION_MS },
        { transform: "translate(0px, 0px) scale(1.05)", borderRadius: "0px", offset: 166.67 / SHRINK_DURATION_MS },
        { transform: `translate(${startDx}px, ${startDy}px) scale(${scale0})`, borderRadius: "8px", offset: 1 },
      ],
      { duration: SHRINK_DURATION_MS, easing: "linear", fill: "forwards" },
    );
    anim.onfinish = () => setZoomPhase("idle");
    return () => anim.cancel();
  }, [zoomPhase]);

  // Only intercept Escape while the zoom overlay is visible; page navigation belongs to OriginalPageSwitch.
  useEffect(() => {
    if (zoomPhase === "idle") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (zoomPhase === "expanded" || zoomPhase === "expanding") {
        setZoomPhase("shrinking");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [zoomPhase]);

  const navigateWithSlide = (delta: -1 | 1) => {
    if (delta === -1 && !hasPrev) return;
    if (delta === 1 && !hasNext) return;
    if (zoomPhase !== "idle") return;
    setSlideDir(delta);
    onNavigate(delta);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoomPhase !== "idle") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select, [role='tab']")) return;
    swipeStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || start.pointerId !== event.pointerId || zoomPhase !== "idle") return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      navigateWithSlide(dx < 0 ? 1 : -1);
    }
  };

  const toggleVoicePreview = () => {
    if (!voiceUrl) return;
    if (playingVoice && audioRef.current) {
      audioRef.current.pause();
      setPlayingVoice(false);
      return;
    }
    const audio = new Audio(voiceUrl);
    audioRef.current = audio;
    audio.onended = () => setPlayingVoice(false);
    setPlayingVoice(true);
    void audio.play().catch(() => setPlayingVoice(false));
  };

  const handleSwitchVariant = () => {
    if (!dualVariant || !onSwitchVariant) return;
    const next: CardVariant = activeVariant === "after_training" ? "normal" : "after_training";
    onSwitchVariant(next);
  };

  const centerX = "var(--ui-page-window-center-x)";
  const centerY = "var(--ui-page-window-center-y)";
  const displayName = mode === "mine" && manifest ? formatCardDisplayName(manifest) : (title ? `[${title}]${characterName}` : characterName);
  const starSize = 38;
  const isZoomOverlayVisible = zoomPhase !== "idle";

  return (
    <UiPageViewport fullWindow>
      <section className="card-detail-page-root" aria-label="卡牌详情">
        <div
          ref={stageRef}
          className="card-detail-swipe-stage"
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { swipeStartRef.current = null; }}
        >
          {/* Left panel (543x580 at pixel (95, 127)) */}
          <div
            className="card-detail-left-panel"
            style={{ left: `calc(${centerX} - 572px)`, top: `calc(${centerY} - 248px)` }}
          >
            <OriginalSprite
              atlas="menu"
              sprite="bg_base_r12"
              scale={1}
              spriteType={1}
              style={{ position: "absolute", left: 0, top: 0, width: 543, height: 580, pointerEvents: "none" }}
            />

            {/* Title header box (494x96) */}
            <div className="card-detail-title-box">
              <OriginalSprite
                atlas="menu"
                sprite="bg_base_r12_upperside_flat"
                scale={1}
                spriteType={1}
                tint={{ r: 0xf2 / 255, g: 0xf2 / 255, b: 0xf2 / 255 }}
                style={{ position: "absolute", left: 0, top: 0, width: 494, height: 96, pointerEvents: "none" }}
              />
              <div className="card-detail-band-slot" title={bandName}>
                {officialBandLogoUrl ? (
                  <img
                    src={officialBandLogoUrl}
                    alt={bandName}
                    draggable={false}
                    style={{ maxWidth: 148, maxHeight: 70, objectFit: "contain", display: "block" }}
                  />
                ) : customBandUrl ? (
                  <img
                    src={customBandUrl}
                    alt={bandName}
                    draggable={false}
                    style={{ maxWidth: 120, maxHeight: 68, objectFit: "contain" }}
                  />
                ) : (
                  <span className="card-detail-band-fallback"><span className="card-detail-band-fallback-text">{bandName}</span></span>
                )}
              </div>
              <div className="card-detail-title-texts">
                <div className="card-detail-card-title" title={title || displayName}>{title || "无称号"}</div>
                <div className="card-detail-char-name" title={characterName}>{characterName}</div>
              </div>
            </div>

            {/* Card art frame (483x318) */}
            <div ref={artFrameRef} className="card-detail-art-frame">
              {artUrl && (
                <img
                  src={artUrl}
                  alt={displayName}
                  draggable={false}
                  className="card-detail-art-img"
                />
              )}
              {artLoading && (
                <div className="card-detail-art-loading">
                  <OriginalSprite
                    atlas="menu"
                    sprite="point_loading"
                    scale={1}
                    spriteType={0}
                    className="card-detail-spinner"
                    style={{ width: 48, height: 48 }}
                  />
                  <span>正在加载卡面……</span>
                </div>
              )}
              {!artLoading && artError && (
                <div className="card-detail-art-loading">
                  <span>卡面加载失败</span>
                  {official && (
                    <OriginalButton spriteScale={1}
                      tone="gray"
                      style={{ width: 112, height: 40, fontSize: 16 }}
                      onClick={official.onRetryArt}
                    >
                      重试
                    </OriginalButton>
                  )}
                </div>
              )}
              <div className={`card-detail-art-border is-rarity-${rarity}`} />

              <div className={`card-detail-on-card-info ${isZoomOverlayVisible ? "is-hidden" : ""}`}>
                <OriginalSprite
                  atlas="menu"
                  sprite={attrSprite}
                  scale={1}
                  spriteType={0}
                  style={{ position: "absolute", right: 8, top: 8, width: 50, height: 50 }}
                />
                {Array.from({ length: rarity }, (_, idx) => (
                  <OriginalSprite
                    key={idx}
                    atlas="menu"
                    sprite={starSprite}
                    scale={1}
                    spriteType={0}
                    style={{ position: "absolute", left: 6, bottom: 6 + idx * 30, width: starSize, height: starSize }}
                  />
                ))}
                {dualVariant && (
                  <OriginalButton spriteScale={1}
                    tone="gray"
                    className="card-detail-mini-btn"
                    style={{ right: 66 }}
                    disabled={busy}
                    aria-label={activeVariant === "after_training" ? "切换为特训前" : "切换为特训后"}
                    title={activeVariant === "after_training" ? "切换为特训前" : "切换为特训后"}
                    onClick={handleSwitchVariant}
                  >
                    <OriginalSprite
                      atlas="menu"
                      sprite="icon_pictchange"
                      scale={1}
                      spriteType={0}
                      style={{ width: 32, height: 32 }}
                    />
                  </OriginalButton>
                )}
                <OriginalButton spriteScale={1}
                  tone="gray"
                  className="card-detail-mini-btn"
                  style={{ right: 10 }}
                  disabled={!artUrl || artLoading}
                  aria-label="放大预览卡面"
                  title="放大预览卡面"
                  onClick={() => artUrl && setZoomPhase("expanding")}
                >
                  <OriginalSprite
                    atlas="menu"
                    sprite="icon_expansion"
                    scale={1}
                    spriteType={0}
                    style={{ width: 30, height: 30 }}
                  />
                </OriginalButton>
              </div>
            </div>

            {/* Bottom action buttons ("mine") or ID & released servers ("official") */}
            {mode === "official" && official && (
              <div className="card-detail-official-meta">
                <span>
                  {`#${official.situationId} · 已实装：${official.availableServers.map((s) => OFFICIAL_SERVER_LABELS[s]).join("、")}`}
                </span>
              </div>
            )}
            {mode === "mine" && (
              <div className="card-detail-big-btns">
                <div className="card-detail-big-btn-wrap">
                  {isDisplay && (
                    <div className="card-detail-big-badge">
                      <OriginalSprite
                        atlas="menu"
                        sprite="label_round_pink"
                        scale={1}
                        spriteType={1}
                        style={{ position: "absolute", left: 0, top: 0, width: 84, height: 30 }}
                      />
                      <span className="card-detail-big-badge-text">展示中</span>
                    </div>
                  )}
                  <OriginalButton spriteScale={1}
                    tone="gray"
                    className={`card-detail-big-btn ${!isDisplay && !canSetDisplay ? "is-soft-disabled" : ""}`}
                    aria-disabled={!isDisplay && !canSetDisplay ? true : undefined}
                    title={!isDisplay && !canSetDisplay ? MISSING_STANDING_TRIM_MESSAGE : undefined}
                    disabled={busy}
                    onClick={onToggleDisplayCard}
                  >
                    {isDisplay ? "取消展示图片" : "设为展示图片"}
                  </OriginalButton>
                </div>

                <div className="card-detail-big-btn-wrap">
                  {isLightBg && (
                    <div className="card-detail-big-badge">
                      <OriginalSprite
                        atlas="menu"
                        sprite="label_round_pink"
                        scale={1}
                        spriteType={1}
                        style={{ position: "absolute", left: 0, top: 0, width: 84, height: 30 }}
                      />
                      <span className="card-detail-big-badge-text">背景中</span>
                    </div>
                  )}
                  <OriginalButton spriteScale={1}
                    tone="gray"
                    className="card-detail-big-btn"
                    disabled={busy}
                    onClick={onToggleLightBackgroundCard}
                  >
                    {isLightBg ? "取消轻量背景" : "设为轻量背景"}
                  </OriginalButton>
                </div>
              </div>
            )}
          </div>

          {/* Right tabbed panel (576x580 at pixel (663, 127)) */}
          <div
            className="card-detail-right-wrap"
            style={{ left: `calc(${centerX} - 4px)`, top: `calc(${centerY} - 248px)` }}
          >
            <div className="card-detail-tabs" role="tablist" aria-label="卡牌详情页签">
              <button
                data-input-only=""
                type="button"
                role="tab"
                aria-selected={activeTab === "stats"}
                className={`card-detail-tab-btn ${activeTab === "stats" ? "is-active" : ""}`}
                style={{ width: 284 }}
                onClick={() => setActiveTab("stats")}
              >
                <OriginalSprite
                  atlas="menu"
                  sprite="tab_large_bg"
                  scale={1}
                  spriteType={1}
                  style={{ position: "absolute", left: 0, top: 0, width: 284, height: 49, pointerEvents: "none" }}
                />
                {activeTab === "stats" && (
                  <OriginalSprite
                    atlas="menu"
                    sprite="tab_large_color"
                    scale={1}
                    spriteType={1}
                    tint={{ r: 1, g: 0x3b / 255, b: 0x72 / 255 }}
                    style={{ position: "absolute", left: 4, top: 4, width: 276, height: 44, pointerEvents: "none" }}
                  />
                )}
                <span style={{ position: "relative", zIndex: 1 }}>数值</span>
              </button>

              <button
                data-input-only=""
                type="button"
                role="tab"
                aria-selected={activeTab === "cutin"}
                className={`card-detail-tab-btn ${activeTab === "cutin" ? "is-active" : ""}`}
                style={{ width: 288 }}
                onClick={() => setActiveTab("cutin")}
              >
                <OriginalSprite
                  atlas="menu"
                  sprite="tab_large_bg"
                  scale={1}
                  spriteType={1}
                  style={{ position: "absolute", left: 0, top: 0, width: 288, height: 49, pointerEvents: "none" }}
                />
                {activeTab === "cutin" && (
                  <OriginalSprite
                    atlas="menu"
                    sprite="tab_large_color"
                    scale={1}
                    spriteType={1}
                    tint={{ r: 1, g: 0x3b / 255, b: 0x72 / 255 }}
                    style={{ position: "absolute", left: 4, top: 4, width: 280, height: 44, pointerEvents: "none" }}
                  />
                )}
                <span style={{ position: "relative", zIndex: 1 }}>小人与切入</span>
              </button>
            </div>

            <div className="card-detail-right-body">
              <OriginalSprite
                atlas="menu"
                sprite="bg_base_r12_upperside_flat"
                scale={1}
                spriteType={1}
                style={{ position: "absolute", left: 0, top: 0, width: 576, height: 532, pointerEvents: "none" }}
              />

              {activeTab === "stats" ? (
                <>
                  <div className="card-detail-total-row">
                    <div className="card-detail-total-left">
                      <OriginalSprite
                        atlas="menu"
                        sprite="point_mainband_totalpower"
                        scale={1}
                        spriteType={0}
                        style={{ width: 34, height: 34 }}
                      />
                      <span>综合能力</span>
                    </div>
                    <span className="card-detail-total-val">{totalPower}</span>
                  </div>

                  <div className="card-detail-stats-row">
                    {([
                      { label: "演出", value: stats.performance, tint: { r: 0xf7 / 255, g: 0x6d / 255, b: 0xa2 / 255 } },
                      { label: "技巧", value: stats.technique, tint: { r: 0x50 / 255, g: 0xb9 / 255, b: 0xeb / 255 } },
                      { label: "形象", value: stats.visual, tint: { r: 0xfd / 255, g: 0xc7 / 255, b: 0x4e / 255 } },
                    ] as const).map((item) => (
                      <div key={item.label} className="card-detail-stat-col">
                        <div className="card-detail-stat-pill">
                          <OriginalSprite
                            atlas="menu"
                            sprite="label_round_h24"
                            scale={1}
                            spriteType={1}
                            tint={item.tint}
                            style={{ position: "absolute", left: 0, top: 0, width: 160, height: 24, pointerEvents: "none" }}
                          />
                          <span className="card-detail-stat-pill-text">{item.label}</span>
                        </div>
                        <span className="card-detail-stat-num">{item.value}</span>
                      </div>
                    ))}
                  </div>

                  <div className="card-detail-action-row">
                    {mode === "mine" ? (
                      <>
                        <OriginalButton spriteScale={1} tone="gray" className="card-detail-action-btn" disabled={busy} onClick={onEdit}>
                          编辑
                        </OriginalButton>
                        <OriginalButton spriteScale={1} tone="gray" className="card-detail-action-btn" disabled={busy} onClick={onExport}>
                          导出
                        </OriginalButton>
                        <OriginalButton spriteScale={1} tone="gray" className="card-detail-action-btn" disabled={busy} onClick={onDelete}>
                          删除
                        </OriginalButton>
                      </>
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", gap: 24, width: "100%" }}>
                        <OriginalButton spriteScale={1}
                          tone="pink"
                          className="card-detail-action-btn"
                          style={{ width: 200 }}
                          disabled={busy || officialImportDisabled}
                          onClick={onImportOfficial}
                        >
                          导入卡牌
                        </OriginalButton>
                        <OriginalCheckBox
                          label="含满突破"
                          checked={includeLimitBreak}
                          disabled={busy}
                          onChange={(checked) => onIncludeLimitBreakChange?.(checked)}
                          labelWidth={128}
                        />
                      </div>
                    )}
                  </div>

                  <div className="card-detail-dot-line" aria-hidden="true">
                    {Array.from({ length: 38 }, (_, idx) => (
                      <OriginalSprite
                        key={idx}
                        atlas="menu"
                        sprite="line_dot"
                        scale={1}
                        spriteType={0}
                        style={{ width: 6, height: 6, flex: "none" }}
                      />
                    ))}
                  </div>

                  <div className="card-detail-skill-head">
                    <OriginalRoundCaption text="技能" />
                    <span className="card-detail-skill-name">
                      {skill ? (skill.name.trim() || "未命名技能") : "无技能"}
                    </span>
                  </div>

                  {skill && (
                    <div className="card-detail-skill-dur">{`持续时间  ${skill.durationSec} 秒`}</div>
                  )}

                  {skill && (
                    <div className="card-detail-skill-desc">
                      {skill.description.trim() || "无描述"}
                    </div>
                  )}

                  {!skill && <div style={{ flex: 1 }} />}
                  <p className="card-detail-inline-note">
                    ※数值与技能会随卡牌保存和导出，当前演出中不生效。
                  </p>
                </>
              ) : (
                <div className="card-detail-cutin-body">
                  <div className="card-detail-cutin-row">
                    <OriginalRoundCaption text="舞台小人" />
                    <div className="card-detail-cutin-val">
                      {(mode === "mine" ? manifest?.stageChibi?.assetCode : official?.sdResourceName)
                        ? `官方服装：${mode === "mine" ? manifest?.stageChibi?.assetCode : official?.sdResourceName}`
                        : "默认小人"}
                    </div>
                  </div>

                  <div className="card-detail-cutin-row">
                    <OriginalRoundCaption text="切入台词" />
                    <div className="card-detail-cutin-val">
                      {manifest?.cutIn?.text?.trim() || "无切入台词"}
                    </div>
                  </div>

                  <div className="card-detail-cutin-row">
                    <OriginalRoundCaption text="切入语音" />
                    <div className="card-detail-cutin-val" style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      {voiceUrl ? (
                        <OriginalButton spriteScale={1} tone="gray" style={{ width: 120, height: 42, fontSize: 18 }} onClick={toggleVoicePreview}>
                          {playingVoice ? "停止" : "试听"}
                        </OriginalButton>
                      ) : (
                        <span>无切入语音</span>
                      )}
                    </div>
                  </div>

                  <div style={{ flex: 1 }} />
                  <p className="card-detail-inline-note">
                    ※舞台小人与切入内容会随卡牌保存和导出，当前演出中不生效。
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Prev/Next pagination arrows (hidden at first/last, no wrapping) */}
        {hasPrev && !isZoomOverlayVisible && (
          <button
            data-input-only=""
            type="button"
            className="card-detail-arrow-btn is-left"
            style={{ left: `calc(${centerX} - 608px)`, top: `calc(${centerY} + 44px)` }}
            aria-label="上一张卡牌"
            onClick={() => navigateWithSlide(-1)}
          >
            <OriginalSprite
              atlas="menu"
              sprite="button_unit_slide_left"
              scale={1}
              spriteType={0}
              style={{ width: 52, height: 76 }}
            />
          </button>
        )}
        {hasNext && !isZoomOverlayVisible && (
          <button
            data-input-only=""
            type="button"
            className="card-detail-arrow-btn is-right"
            style={{ left: `calc(${centerX} + 608px)`, top: `calc(${centerY} + 44px)` }}
            aria-label="下一张卡牌"
            onClick={() => navigateWithSlide(1)}
          >
            <OriginalSprite
              atlas="menu"
              sprite="button_unit_slide_right"
              scale={1}
              spriteType={0}
              style={{ width: 52, height: 76 }}
            />
          </button>
        )}

        {/* Expanded fullscreen art portal covering top header */}
        {isZoomOverlayVisible && artUrl && createPortal(
          <div
            className="card-expand-portal"
            data-original-dialog-overlay=""
            role="dialog"
            aria-label="卡面放大预览"
            onClick={() => {
              if (zoomPhase === "expanded" || zoomPhase === "expanding") {
                setZoomPhase("shrinking");
              }
            }}
          >
            <div ref={expandBackdropRef} className="card-expand-backdrop" />
            <div ref={expandFrameRef} className="card-expand-frame">
              <img src={artUrl} alt={displayName} draggable={false} className="card-expand-img" />
            </div>
          </div>,
          document.body,
        )}
      </section>
    </UiPageViewport>
  );
}
