import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import cardProfile from "../../data/originalCardPagesProfile.json";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import type { ApplicationResourceSlot } from "../../resources/selections";
import {
  cardContentFontFamily,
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
import { OriginalPrefabModel, type OriginalPrefab } from "../originalPrefabModel";
import { OriginalPrefabView, type OriginalViewBindings } from "../OriginalPrefabView";
import { OriginalButton, OriginalSprite } from "../OriginalUi";
import { UiPageViewport } from "../UiViewport";
import { useUiViewport } from "../useUiViewport";
import { useOriginalFontRevision } from "../useOriginalFontRevision";
import { useCardMediaUrl } from "./useCardMediaUrl";
import "./cardPages.css";

const SWIPE_THRESHOLD_PX = 15;
const SLIDE_DURATION_MS = 250;
const EXPAND_DURATION_MS = 433;
const SHRINK_DURATION_MS = 333;
const LETTERBOX_FADE_MS = 250;

const DETAIL_PREFAB = cardProfile.prefabs.situationDetail as unknown as OriginalPrefab;
const VIEW1_NODE_ID = 47;

const DARK_TEXT = { r: 80 / 255, g: 80 / 255, b: 80 / 255, a: 1 };
const WHITE_TEXT = { r: 1, g: 1, b: 1, a: 1 };
const PINK_TEXT = { r: 1, g: 59 / 255, b: 114 / 255, a: 1 };

const STAR_NODES = [
  { nodeId: 240, spriteId: 1517 },
  { nodeId: 238, spriteId: 1516 },
  { nodeId: 242, spriteId: 1518 },
  { nodeId: 241, spriteId: 1510 },
  { nodeId: 239, spriteId: 1514 },
] as const;

const OFFICIAL_BAND_LOGO_SLOTS: Readonly<Record<number, ApplicationResourceSlot>> = {
  1: "ui.field-band-logo.001",
  2: "ui.field-band-logo.002",
  3: "ui.field-band-logo.003",
  4: "ui.field-band-logo.004",
  5: "ui.field-band-logo.005",
  18: "ui.field-band-logo.018",
  21: "ui.field-band-logo.021",
  45: "ui.field-band-logo.045",
};

function frameSlotForCard(rarity: CardRarity, attribute: CardAttribute): ApplicationResourceSlot {
  if (rarity === 1) return `ui.card-pages.frame.n-${attribute}`;
  if (rarity === 2) return "ui.card-pages.frame.r-silver";
  if (rarity === 3) return "ui.card-pages.frame.s-gold";
  if (rarity === 4) return "ui.card-pages.frame.ss-rainbow";
  return "ui.card-pages.frame.ur-orange";
}

function defaultMaxLevel(rarity: CardRarity, variant: CardVariant): number {
  if (rarity === 1) return 20;
  if (rarity === 2) return 30;
  if (rarity === 3) return variant === "after_training" ? 50 : 40;
  if (rarity === 4) return variant === "after_training" ? 60 : 50;
  return variant === "after_training" ? 60 : 50;
}

const BASE_OMIT_IDS = new Set<number>([
  1212, // CardImage rendered clipped inside base (1242)
  1222, // ReductionButton invisible sprite
  1232, // NormalImageLoader
  1243, // AfterTrainingImageLoader
  1246, // loading spinner (shown conditionally inside 1242)
  1842, // masterrank_1 extra-atlas sprite
  1802, // bg_masterrank
  1880, 1652, // gauge Mask sprites (NGUI shader masks, opaque gray in CSS)
  1209, 1374, 1716, 1439, 1447, 1725, // individual stat & bonus labels (rendered inline)
  1239, 1490, // total & total bonus labels (rendered inline)
  1718, 1234, 1207, 1694, // Level Lv. X / Y (rendered inline for multi-digit alignment)
  1412, 1348, 1317, 1470, // Skill Lv. X / Y (rendered inline for multi-digit alignment)
  1735, 1738, // Title prefix & character name (single-line shrink with floor & ellipsis)
]);

export interface OfficialCardDetailPayload {
  readonly situationId: number;
  readonly title: string;
  readonly characterName: string;
  readonly band: CardBand;
  readonly rarity: CardRarity;
  readonly attribute: CardAttribute;
  readonly stats: { readonly performance: number; readonly technique: number; readonly visual: number };
  readonly bonusStats?: { readonly performance: number; readonly technique: number; readonly visual: number };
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
  readonly includeLimitBreak?: boolean;
  readonly onIncludeLimitBreakChange?: (next: boolean) => void;
  readonly onImportOfficial?: () => void;
  readonly officialImportDisabled?: boolean;
}

type DetailTab = "stats" | "more";
type ZoomPhase = "idle" | "expanding" | "expanded" | "shrinking";

function SingleLineFitLabel({
  text,
  left,
  top,
  width,
  height,
  fontSize,
  minFontSize,
  fontFamily,
}: {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  minFontSize: number;
  fontFamily?: string;
}) {
  const fontRevision = useOriginalFontRevision();
  const outerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = textRef.current;
    if (!outer || !inner) return;
    const outerRect = outer.getBoundingClientRect();
    const scale = outerRect.width > 0 ? outerRect.width / width : 1;
    const prevMaxWidth = inner.style.maxWidth;
    const prevOverflow = inner.style.overflow;
    const prevFlexShrink = inner.style.flexShrink;
    inner.style.maxWidth = "none";
    inner.style.overflow = "visible";
    inner.style.flexShrink = "0";
    let size = fontSize;
    outer.style.fontSize = `${size}px`;
    while (size > minFontSize && inner.getBoundingClientRect().width / scale > width + 0.25) {
      size = Math.max(minFontSize, Math.round((size - 0.5) * 10) / 10);
      outer.style.fontSize = `${size}px`;
    }
    inner.style.maxWidth = prevMaxWidth;
    inner.style.overflow = prevOverflow;
    inner.style.flexShrink = prevFlexShrink;
  }, [fontFamily, fontRevision, fontSize, minFontSize, text, width]);

  return (
    <div
      ref={outerRef}
      className="card-detail-single-line-label"
      title={text}
      style={{
        left,
        top,
        width,
        height,
        transform: "translateY(-50%)",
        fontFamily,
        fontSize,
      }}
    >
      <span ref={textRef} className="card-detail-single-line-text">{text}</span>
    </div>
  );
}

function DarkHeaderBox({
  top,
  height,
  title,
  children,
}: {
  top: number;
  height: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ position: "absolute", left: 20, top, width: 528, height, pointerEvents: "auto" }}>
      <OriginalSprite
        atlas="menu"
        sprite="bg_base_r6_inside"
        scale={1}
        spriteType={1}
        style={{ position: "absolute", left: 0, top: 0, width: 528, height, pointerEvents: "none" }}
      />
      <OriginalSprite
        atlas="menu"
        sprite="label_r6_underside_flat"
        scale={1}
        spriteType={1}
        tint={{ r: 80 / 255, g: 80 / 255, b: 80 / 255 }}
        style={{ position: "absolute", left: 0, top: 0, width: 528, height: 32, pointerEvents: "none" }}
      />
      <div
        style={{
          position: "absolute", left: 0, top: 0, width: 528, height: 32,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 20, fontWeight: 700, color: "#ffffff", letterSpacing: 0.5,
          pointerEvents: "none",
        }}
      >
        {title}
      </div>
      <div
        style={{
          position: "absolute", left: 16, right: 16, top: 40, bottom: 10,
          display: "flex", flexDirection: "column", justifyContent: "center", gap: 8,
          fontSize: 20, color: "#505050", lineHeight: 1.35,
        }}
      >
        {children}
      </div>
    </div>
  );
}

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
  onImportOfficial,
  includeLimitBreak = false,
  onIncludeLimitBreakChange,
  officialImportDisabled = false,
}: CardDetailPageProps) {
  const manager = useApplicationResourceManager();
  const viewport = useUiViewport();
  const [activeTab, setActiveTab] = useState<DetailTab>("stats");
  const [playingVoice, setPlayingVoice] = useState(false);
  const [zoomPhase, setZoomPhase] = useState<ZoomPhase>("idle");
  const [slideDir, setSlideDir] = useState<-1 | 1 | 0>(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const artSlotRef = useRef<HTMLDivElement>(null);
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
    const slot = OFFICIAL_BAND_LOGO_SLOTS[band.bandId];
    if (!slot) return null;
    const resolved = manager.resolveBuiltinSlotUrl(slot);
    return resolved.status === "accepted" ? resolved.value : null;
  }, [band, manager]);

  const rarity: CardRarity = mode === "mine" && manifest ? manifest.rarity : (official?.rarity ?? 1);
  const attribute: CardAttribute = mode === "mine" && manifest ? manifest.attribute : (official?.attribute ?? "happy");
  const frameUrl = useMemo(() => {
    const resolved = manager.resolveBuiltinSlotUrl(frameSlotForCard(rarity, attribute));
    return resolved.status === "accepted" ? resolved.value : null;
  }, [attribute, manager, rarity]);

  const stats = mode === "mine" && manifest
    ? manifest.stats
    : (official?.stats ?? { performance: 0, technique: 0, visual: 0 });
  const bonusStats = mode === "official" ? official?.bonusStats : undefined;
  const totalPower = getCardTotalPower(stats);
  const totalBonus = bonusStats
    ? bonusStats.performance + bonusStats.technique + bonusStats.visual
    : 0;
  const skill = mode === "mine" ? manifest?.skill : official?.skill;
  const dualVariant = mode === "mine" && manifest ? isDualVariantCard(manifest) : Boolean(official?.hasTraining);
  const starSprite = getStarSprite(activeVariant);
  const attrSprite = getAttributeSprite(attribute);
  const maxLv = defaultMaxLevel(rarity, activeVariant);

  const isDisplay = mode === "mine" && card ? prefs.displayCardId === card.cardId : false;
  const isLightBg = mode === "mine" && card ? prefs.lightBackgroundCardId === card.cardId : false;
  const canSetDisplay = mode === "mine" && manifest ? hasStandingTrim(manifest, activeVariant) : false;

  const cardIdentityKey = mode === "mine" ? `mine:${card?.cardId ?? ""}` : `official:${official?.situationId ?? ""}`;
  const hasPrev = index > 0;
  const hasNext = index < total - 1;
  const displayName = manifest
    ? formatCardDisplayName(manifest)
    : (title ? `[${title}]${characterName}` : characterName);
  const isZoomOverlayVisible = zoomPhase !== "idle";

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
      setPlayingVoice(false);
    };
  }, [cardIdentityKey, activeTab, voiceUrl]);

  useEffect(() => {
    setZoomPhase("idle");
  }, [cardIdentityKey]);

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

  useLayoutEffect(() => {
    if (zoomPhase !== "expanding" && zoomPhase !== "shrinking") return;
    const frameEl = expandFrameRef.current;
    const backdropEl = expandBackdropRef.current;
    const srcRect = artSlotRef.current?.getBoundingClientRect();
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
    const scale0 = Math.max(srcRect.width / target.width, srcRect.height / target.height);
    const dipScale = scale0 * (0.335 / 0.36);

    frameEl.style.left = `${target.left}px`;
    frameEl.style.top = `${target.top}px`;
    frameEl.style.width = `${target.width}px`;
    frameEl.style.height = `${target.height}px`;

    if (zoomPhase === "expanding") {
      backdropEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: LETTERBOX_FADE_MS, easing: "linear", fill: "forwards" });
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

    backdropEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LETTERBOX_FADE_MS, easing: "linear", fill: "forwards" });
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

  useEffect(() => {
    if (zoomPhase === "idle") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (zoomPhase === "expanded" || zoomPhase === "expanding") setZoomPhase("shrinking");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [zoomPhase]);

  const navigateWithSlide = (delta: -1 | 1) => {
    if ((delta === -1 && !hasPrev) || (delta === 1 && !hasNext) || zoomPhase !== "idle") return;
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
    if (Math.abs(dx) > SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) navigateWithSlide(dx < 0 ? 1 : -1);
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
    onSwitchVariant(activeVariant === "after_training" ? "normal" : "after_training");
  };

  const displayStatusText = mode === "official"
    ? "导入后可用"
    : isDisplay
      ? "使用中"
      : !canSetDisplay
        ? "缺少透明立绘"
        : "未使用";
  const lightBgStatusText = mode === "official" ? "导入后可用" : isLightBg ? "使用中" : "未使用";
  const displayTitle = title || "无称号";
  const skillNameText = skill ? (skill.name.trim() || "未命名技能") : "无技能";
  const skillDescText = skill ? (skill.description.trim() || "无描述") : "该卡牌未设置技能";
  const cutInText = manifest?.cutIn?.text?.trim() || "无切入台词";

  const detailModel = useMemo(() => {
    const nodes: Record<number, { active?: boolean; x?: number; y?: number; scaleX?: number; scaleY?: number }> = {
      31: { active: false }, // ReductionButton (collapse overlay belongs to expand portal)
      76: { active: false }, // masterrank badge on card
      22: { active: false }, // EpisodeButton UnacquiredIcon
      29: { active: false }, // MemorialEpisodeButton UnacquiredIcon
      337: { active: false }, // animationEpisodeIcon
      37: { active: false }, // EmptyEpisodeLabel
      233: { active: false }, // StatusOnlyTab
      462: { active: false }, // BreakingLimitPage (tab 2 rendered with DarkHeaderBox)
      222: { active: activeTab === "stats" }, // StatusPage
      232: { active: false }, // SpecialTrainingButton
      235: { active: false }, // SkillPracticeButton
      39: { active: false }, // Level ExpGauge ConstLabel ("あと")
      359: { active: false }, // Skill ExpGauge ConstLabel ("あと")
      253: { active: false }, // hidden duplicate SPTraning label
      363: { active: mode === "official" }, // SPTraningParent checkbox ("含满突破")
      87: { active: includeLimitBreak }, // CheckIcon
      386: { active: false }, // DisableCover (keep import checkbox un-grayed while busy)
      526: { active: false }, // GrayoutCover
      274: { active: mode === "official" }, // EpisodeButton lockIcon
      476: { active: mode === "official" }, // MemorialEpisodeButton lockIconBase
      566: { active: busy }, // EpisodeButton Cover
      545: { active: busy }, // MemorialEpisodeButton Cover
      295: { active: !dualVariant || busy }, // IllustChangeButton Cover
      365: { active: !artUrl || artLoading }, // ExpandButton Cover
      122: { active: mode === "mine" ? busy : (busy || officialImportDisabled) }, // TrainingButton Cover
      277: { active: false }, // Tab/1 cover
      543: { active: false }, // Tab/2 cover
      488: { active: activeTab !== "stats" }, // Tab/1 pink overlay (visible when inactive)
      182: { active: activeTab !== "more" }, // Tab/2 pink overlay (visible when inactive)
      256: { active: Boolean(skill) }, // Skill gauge front
      278: { active: Boolean(skill) }, // Skill gauge highlight
      6: { x: 80 }, // performance caption label centered inside parent pill (width=160)
    };
    STAR_NODES.forEach((star, idx) => {
      nodes[star.nodeId] = { active: rarity >= idx + 1 };
    });

    const components: Record<number, Record<string, any>> = {
      1515: { mSpriteName: attrSprite },
      1709: { mText: "首页与结算图片", mDepth: busy ? 25 : 15, mColor: busy ? WHITE_TEXT : DARK_TEXT },
      1606: { mText: displayStatusText, mDepth: busy ? 25 : 15, mColor: busy ? WHITE_TEXT : isDisplay ? PINK_TEXT : DARK_TEXT },
      1664: { mText: "轻量模式背景", mDepth: busy ? 25 : 15, mColor: busy ? WHITE_TEXT : DARK_TEXT },
      1441: { mText: lightBgStatusText, mDepth: busy ? 25 : 15, mColor: busy ? WHITE_TEXT : isLightBg ? PINK_TEXT : DARK_TEXT },
      1726: { mText: "数值", mColor: activeTab === "stats" ? DARK_TEXT : WHITE_TEXT },
      1733: { mText: "更多信息", mColor: activeTab === "more" ? DARK_TEXT : WHITE_TEXT },
      1251: { mText: "综合能力" },
      1210: { mText: "演出", mPivot: 4 },
      1347: { mText: "技巧" },
      1282: { mText: "形象" },
      1241: { mText: "等级" },
      1225: { mText: "MAX" },
      1299: { mText: "含满突破" },
      1542: { mText: mode === "mine" ? "编辑" : "导入卡牌" },
      1405: { mText: "技能" },
      1230: { mText: skillNameText },
      1537: { mText: skill ? "MAX" : "" },
      1211: { mText: skillDescText, mColor: DARK_TEXT },
      1865: { mColor: { r: 0, g: 0, b: 0, a: 0.22 } },
      1832: { mColor: { r: 0, g: 0, b: 0, a: 0.22 } },
    };
    for (const star of STAR_NODES) {
      components[star.spriteId] = { mSpriteName: starSprite };
    }
    if (mode === "official" && !busy) {
      components[1838] = { disableSpriteElement: null };
      components[1804] = { disableSpriteElement: null };
    }

    return new OriginalPrefabModel(DETAIL_PREFAB, { nodes, components });
  }, [
    activeTab, artLoading, artUrl, attrSprite, busy, canSetDisplay, characterName,
    displayStatusText, dualVariant, includeLimitBreak, isDisplay, isLightBg,
    lightBgStatusText, mode, officialImportDisabled, rarity, skill, starSprite, title,
  ]);

  const bindings = useMemo<OriginalViewBindings>(() => ({
    omit: BASE_OMIT_IDS,
    fontFamilies: {
      1230: cardContentFontFamily(skillNameText),
      1211: cardContentFontFamily(skillDescText),
    },
    textures: {
      1399: (
        <div className="card-detail-band-slot" title={bandName}>
          {officialBandLogoUrl ? (
            <img src={officialBandLogoUrl} alt={bandName} draggable={false} style={{ maxWidth: 170, maxHeight: 80, objectFit: "contain", display: "block" }} />
          ) : customBandUrl ? (
            <img src={customBandUrl} alt={bandName} draggable={false} style={{ maxWidth: 120, maxHeight: 68, objectFit: "contain", display: "block" }} />
          ) : (
            <span className="card-detail-band-fallback"><span className="card-detail-band-fallback-text" style={{ fontFamily: cardContentFontFamily(bandName) }}>{bandName}</span></span>
          )}
        </div>
      ),
      1242: (
        <div ref={artSlotRef} style={{ position: "relative", width: 483, height: 319, overflow: "hidden", background: "#f2f2f2" }}>
          {artUrl && (
            <img
              src={artUrl}
              alt={displayName}
              draggable={false}
              style={{
                position: "absolute", left: "50%", top: "50%",
                width: 483, height: 362.8, objectFit: "cover",
                transform: "translate(-50%, -50%)", display: "block",
              }}
            />
          )}
          {artLoading && (
            <div className="card-detail-art-loading">
              <OriginalSprite atlas="menu" sprite="point_loading" scale={1} spriteType={0} className="card-detail-spinner" style={{ width: 48, height: 48 }} />
              <span>正在加载卡面……</span>
            </div>
          )}
          {!artLoading && artError && (
            <div className="card-detail-art-loading">
              <span>卡面加载失败</span>
              {official && (
                <OriginalButton spriteScale={1} tone="gray" style={{ width: 112, height: 40, fontSize: 16 }} onClick={official.onRetryArt}>
                  重试
                </OriginalButton>
              )}
            </div>
          )}
        </div>
      ),
      1511: frameUrl ? (
        <img src={frameUrl} alt="" draggable={false} style={{ width: 490, height: 328, display: "block", pointerEvents: "none" }} />
      ) : null,
    },
    buttons: {
      1558: {
        action: dualVariant && !busy ? handleSwitchVariant : undefined,
        disabled: !dualVariant || busy,
        label: activeVariant === "after_training" ? "切换为特训前" : "切换为特训后",
      },
      1653: {
        action: artUrl && !artLoading ? () => setZoomPhase("expanding") : undefined,
        disabled: !artUrl || artLoading,
        label: "放大预览卡面",
      },
      1838: {
        action: mode === "mine" && !busy ? onToggleDisplayCard : undefined,
        disabled: mode === "official" || busy,
        label: `首页与结算图片：${displayStatusText}`,
      },
      1804: {
        action: mode === "mine" && !busy ? onToggleLightBackgroundCard : undefined,
        disabled: mode === "official" || busy,
        label: `轻量模式背景：${lightBgStatusText}`,
      },
      1304: {
        action: () => setActiveTab("stats"),
        selected: activeTab === "stats",
        role: "tab",
        label: "数值",
      },
      1425: {
        action: () => setActiveTab("more"),
        selected: activeTab === "more",
        role: "tab",
        label: "更多信息",
      },
      1337: {
        action: mode === "mine" ? (!busy ? onEdit : undefined) : (!busy && !officialImportDisabled ? onImportOfficial : undefined),
        disabled: mode === "mine" ? busy : (busy || officialImportDisabled),
        label: mode === "mine" ? "编辑" : "导入卡牌",
      },
      1297: {
        action: mode === "official" && !busy && onIncludeLimitBreakChange ? () => onIncludeLimitBreakChange(!includeLimitBreak) : undefined,
        disabled: mode !== "official" || busy,
        selected: includeLimitBreak,
        role: "checkbox",
        label: "含满突破",
      },
    },
  }), [
    activeTab, activeVariant, artError, artLoading, artUrl, bandName, busy,
    customBandUrl, displayName, displayStatusText, dualVariant, frameUrl,
    includeLimitBreak, lightBgStatusText, mode, official, officialBandLogoUrl,
    officialImportDisabled, onEdit, onImportOfficial, onIncludeLimitBreakChange,
    onToggleDisplayCard, onToggleLightBackgroundCard, skillDescText, skillNameText,
  ]);

  const chibiCode = mode === "mine" ? manifest?.stageChibi?.assetCode : official?.sdResourceName;
  const serverText = official ? official.availableServers.map(s => OFFICIAL_SERVER_LABELS[s]).join("、") : "";

  return (
    <UiPageViewport fullWindow>
      <section className="card-page-root" aria-label="成员详情" data-card-detail-prefab="situationdetail" style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
        <div
          ref={stageRef}
          className="card-detail-stage"
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { swipeStartRef.current = null; }}
        >
          <div
            className={`original-prefab-origin card-detail-prefab-layer ${isZoomOverlayVisible ? "is-zoom-open" : ""}`}
            style={{ left: "var(--ui-page-window-center-x)", top: "var(--ui-page-window-center-y)", pointerEvents: "auto" }}
          >
              <OriginalPrefabView model={detailModel} root={VIEW1_NODE_ID} bindings={bindings} />

              {/* Single-line title & character name: shrink to >= 60% of authored font size, then ellipsis with hover title */}
              <SingleLineFitLabel
                text={displayTitle}
                left={-358}
                top={-190}
                width={285}
                height={46}
                fontSize={20}
                minFontSize={12}
                fontFamily={cardContentFontFamily(displayTitle)}
              />
              <SingleLineFitLabel
                text={characterName}
                left={-358}
                top={-162}
                width={285}
                height={44}
                fontSize={24}
                minFontSize={14.4}
                fontFamily={cardContentFontFamily(characterName)}
              />

              {/* Exact inline stat rows so multi-digit values and pink (+N) bonuses never overlap */}
              {activeTab === "stats" && (
                <>
                  <div
                    style={{
                      position: "absolute", right: -535, top: -155.2, transform: "translateY(-50%)",
                      display: "flex", alignItems: "baseline", gap: 8, whiteSpace: "nowrap", pointerEvents: "none", zIndex: 12,
                    }}
                  >
                    <span style={{ fontSize: 30, color: "#505050" }}>{totalPower}</span>
                    {totalBonus > 0 && <span style={{ fontSize: 24, color: "#ff3b72" }}>{`(+${totalBonus})`}</span>}
                  </div>
                  {([
                    { x: 26, value: stats.performance, bonus: bonusStats?.performance ?? 0 },
                    { x: 210, value: stats.technique, bonus: bonusStats?.technique ?? 0 },
                    { x: 395, value: stats.visual, bonus: bonusStats?.visual ?? 0 },
                  ] as const).map(item => (
                    <div
                      key={item.x}
                      style={{
                        position: "absolute", left: item.x, top: -81.2, transform: "translateY(-50%)",
                        display: "flex", alignItems: "baseline", gap: 5, whiteSpace: "nowrap", pointerEvents: "none", zIndex: 46,
                      }}
                    >
                      <span style={{ fontSize: 20, color: "#505050" }}>{item.value}</span>
                      {item.bonus > 0 && <span style={{ fontSize: 18, color: "#ff3b72" }}>{`(+${item.bonus})`}</span>}
                    </div>
                  ))}
                  {/* Inline Lv. X / Y rows matching phone capture spacing */}
                  <div
                    style={{
                      position: "absolute", left: 20, top: 10, transform: "translateY(-50%)",
                      display: "flex", alignItems: "baseline", gap: 6, whiteSpace: "nowrap", pointerEvents: "none", zIndex: 12,
                    }}
                  >
                    <span style={{ fontSize: 18, color: "#505050", marginRight: -4 }}>Lv.</span>
                    <span style={{ fontSize: 22, color: "#505050" }}>{maxLv}</span>
                    <span style={{ fontSize: 18, color: "#505050" }}>/</span>
                    <span style={{ fontSize: 18, color: "#505050" }}>{maxLv}</span>
                  </div>
                  <div
                    style={{
                      position: "absolute", left: 20, top: 142, transform: "translateY(-50%)",
                      display: "flex", alignItems: "baseline", gap: 6, whiteSpace: "nowrap", pointerEvents: "none", zIndex: 12,
                    }}
                  >
                    <span style={{ fontSize: 18, color: "#505050", marginRight: -4 }}>Lv.</span>
                    <span style={{ fontSize: 22, color: "#505050" }}>{skill ? 5 : "-"}</span>
                    <span style={{ fontSize: 18, color: "#505050" }}>/</span>
                    <span style={{ fontSize: 18, color: "#505050" }}>{skill ? 5 : "-"}</span>
                  </div>
                </>
              )}

              {/* Tab 2 ("更多信息") using BreakingLimitPage dark-header boxes */}
              {activeTab === "more" && (
                <div style={{ position: "absolute", left: -4, top: -200, width: 568, height: 532, zIndex: 12, pointerEvents: "none" }}>
                  <DarkHeaderBox top={24} height={116} title="舞台小人">
                    <div>{chibiCode ? `官方服装：${chibiCode}` : "默认小人"}</div>
                  </DarkHeaderBox>
                  <DarkHeaderBox top={160} height={mode === "official" ? 168 : 220} title="技能切入">
                    <div style={{ wordBreak: "break-word", fontFamily: cardContentFontFamily(cutInText) }}>{cutInText}</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      {voiceUrl ? (
                        <OriginalButton spriteScale={1} tone="gray" style={{ width: 120, height: 42, fontSize: 18 }} onClick={toggleVoicePreview}>
                          {playingVoice ? "停止" : "试听"}
                        </OriginalButton>
                      ) : (
                        <span style={{ fontSize: 18, color: "#787878" }}>无切入语音</span>
                      )}
                    </div>
                  </DarkHeaderBox>
                  {mode === "official" && official && (
                    <DarkHeaderBox top={348} height={154} title="卡牌信息">
                      <div>{`官方编号：#${official.situationId}`}</div>
                      <div>{`已实装服务器：${serverText}`}</div>
                    </DarkHeaderBox>
                  )}
                </div>
              )}

              {/* Pagination arrows from Controller/Panel */}
              {hasPrev && !isZoomOverlayVisible && (
                <button
                  data-input-only=""
                  type="button"
                  className="card-detail-arrow-btn is-left"
                  style={{ left: -608, top: 44 }}
                  aria-label="上一张卡牌"
                  onClick={() => navigateWithSlide(-1)}
                >
                  <span className="card-detail-arrow-graphic" aria-hidden="true"><OriginalSprite atlas="menu" sprite="button_unit_slide_left" scale={1} spriteType={0} style={{ width: 52, height: 76, display: "block", pointerEvents: "none" }} /></span>
                </button>
              )}
              {hasNext && !isZoomOverlayVisible && (
                <button
                  data-input-only=""
                  type="button"
                  className="card-detail-arrow-btn is-right"
                  style={{ left: 608, top: 44 }}
                  aria-label="下一张卡牌"
                  onClick={() => navigateWithSlide(1)}
                >
                  <span className="card-detail-arrow-graphic" aria-hidden="true"><OriginalSprite atlas="menu" sprite="button_unit_slide_right" scale={1} spriteType={0} style={{ width: 52, height: 76, display: "block", pointerEvents: "none" }} /></span>
                </button>
              )}
            </div>
          </div>

        {isZoomOverlayVisible && artUrl && createPortal(
          <div
            className="card-expand-portal"
            data-original-dialog-overlay=""
            role="dialog"
            aria-label="卡面放大预览"
            onClick={() => {
              if (zoomPhase === "expanded" || zoomPhase === "expanding") setZoomPhase("shrinking");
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
