import { useEffect, useRef, useState } from "react";
import {
  CARD_ATTRIBUTE_LABELS,
  formatDeleteCardConfirmMessage,
  formatCardDisplayName,
  resolveBandName,
  resolveCharacterName,
} from "../../cards/cardDisplayMeta";
import type { StoredCustomCard } from "../../cards/cardLibrary";
import type { CardVariant } from "../../cards/manifest";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalTabSwitch } from "../OriginalTabSwitch";
import { OriginalButton } from "../OriginalUi";
import { CardThumbnail } from "./CardThumbnail";
import { useCardMediaUrl } from "./useCardMediaUrl";
import "./cards.css";

const VARIANT_TABS: readonly { key: CardVariant; label: string }[] = [
  { key: "normal", label: "特训前" },
  { key: "after_training", label: "特训后" },
];

export interface CardDetailViewProps {
  readonly card: StoredCustomCard;
  readonly prefs: CardSelectionPreferences;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onSwitchVariant: (variant: CardVariant) => void;
  readonly onToggleDisplayCard: () => void;
  readonly onToggleLightBackgroundCard: () => void;
  readonly onEdit: () => void;
  readonly onExport: () => void;
  readonly onDelete: () => void;
}

export function CardDetailView({
  card,
  prefs,
  busy,
  onBack,
  onSwitchVariant,
  onToggleDisplayCard,
  onToggleLightBackgroundCard,
  onEdit,
  onExport,
  onDelete,
}: CardDetailViewProps) {
  const { manifest } = card;
  const [zoomed, setZoomed] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pendingSwitchVariant, setPendingSwitchVariant] = useState<CardVariant | null>(null);
  const [playingVoice, setPlayingVoice] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const hasNormal = Boolean(manifest.variants.normal);
  const hasTrained = Boolean(manifest.variants.after_training);
  const dual = hasNormal && hasTrained;
  const activeVisuals = manifest.variants[manifest.activeVariant] ?? manifest.variants.after_training ?? manifest.variants.normal;

  const fullArtUrl = useCardMediaUrl(card.cardId, activeVisuals?.fullArt.sha256);
  const thumbUrl = useCardMediaUrl(card.cardId, activeVisuals?.squareThumb.sha256);
  const emblemUrl = useCardMediaUrl(card.cardId, manifest.band.kind === "custom" ? manifest.band.emblem?.sha256 : undefined);
  const voiceUrl = useCardMediaUrl(card.cardId, manifest.cutIn?.voice?.sha256);

  const isDisplay = prefs.displayCardId === card.cardId;
  const isLightBg = prefs.lightBackgroundCardId === card.cardId;
  const canSetDisplay = Boolean(activeVisuals?.standingTrim);
  const totalPower = manifest.stats.performance + manifest.stats.technique + manifest.stats.visual;

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoomed(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed]);

  useEffect(() => () => {
    audioRef.current?.pause();
    audioRef.current = null;
  }, [voiceUrl]);

  const handleTabSelect = (next: CardVariant) => {
    if (busy || next === manifest.activeVariant) return;
    if (isDisplay && !manifest.variants[next]?.standingTrim) {
      setPendingSwitchVariant(next);
      return;
    }
    onSwitchVariant(next);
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

  const deleteMessage = formatDeleteCardConfirmMessage(isDisplay, isLightBg);

  return (
    <>
      <div className="card-detail-layout">
        <div className="card-detail-visual">
          <button
            data-input-only=""
            type="button"
            className="card-detail-fullart-btn"
            onClick={() => fullArtUrl && setZoomed(true)}
            aria-label="放大预览卡面"
          >
            {fullArtUrl && <img src={fullArtUrl} alt={formatCardDisplayName(manifest)} draggable={false} />}
          </button>
          {dual && (
            <OriginalTabSwitch
              ariaLabel="特训形态"
              width={260}
              tabs={VARIANT_TABS}
              selected={manifest.activeVariant}
              onSelect={handleTabSelect}
            />
          )}
          {!canSetDisplay && (
            <p className="card-detail-warn">当前形态没有透明立绘，无法设为首页与结算的展示图片。</p>
          )}
          <div className="card-detail-actions" style={{ justifyContent: "center" }}>
            <OriginalButton
              tone={isDisplay ? "gray" : "pink"}
              disabled={busy || (!isDisplay && !canSetDisplay)}
              onClick={onToggleDisplayCard}
            >
              {isDisplay ? "取消展示图片" : "设为展示图片"}
            </OriginalButton>
            <OriginalButton
              tone={isLightBg ? "gray" : "pink"}
              disabled={busy}
              onClick={onToggleLightBackgroundCard}
            >
              {isLightBg ? "取消轻量背景" : "设为轻量背景"}
            </OriginalButton>
          </div>
          <p className="card-detail-note">
            {"※仅在「轻量模式」的演出中显示，排练仍使用练习室背景。\n※工程设有自定义背景，或非 HABAHIRO 谱面启用联动皮肤时不生效。"}
          </p>
        </div>

        <div className="card-detail-info">
          <div className="card-detail-header-row">
            <CardThumbnail
              artUrl={thumbUrl}
              alt={formatCardDisplayName(manifest)}
              rarity={manifest.rarity}
              attribute={manifest.attribute}
              band={manifest.band}
              customBandEmblemUrl={emblemUrl}
              variant={manifest.activeVariant}
              size={84}
            />
            <div>
              <h4 className="card-detail-title">{formatCardDisplayName(manifest)}</h4>
              <div className="card-detail-subtitle">
                {resolveBandName(manifest.band)} · {CARD_ATTRIBUTE_LABELS[manifest.attribute]} · ★{manifest.rarity} · {resolveCharacterName(manifest.character)}
              </div>
            </div>
          </div>

          <div className="card-detail-section">
            <span className="card-detail-section-title">三维数值</span>
            <div className="card-detail-stats-grid">
              <div className="card-detail-stat-cell"><span className="card-detail-stat-label">演出</span><span className="card-detail-stat-val">{manifest.stats.performance}</span></div>
              <div className="card-detail-stat-cell"><span className="card-detail-stat-label">技巧</span><span className="card-detail-stat-val">{manifest.stats.technique}</span></div>
              <div className="card-detail-stat-cell"><span className="card-detail-stat-label">形象</span><span className="card-detail-stat-val">{manifest.stats.visual}</span></div>
              <div className="card-detail-stat-cell"><span className="card-detail-stat-label">综合能力</span><span className="card-detail-stat-val">{totalPower}</span></div>
            </div>
          </div>

          <div className="card-detail-section">
            <span className="card-detail-section-title">技能</span>
            {manifest.skill ? (
              <>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#3d333a" }}>
                  {manifest.skill.name.trim() || "未命名技能"}（{manifest.skill.durationSec} 秒）
                </div>
                <p className="card-detail-note">{manifest.skill.description.trim() || "无描述"}</p>
              </>
            ) : (
              <p className="card-detail-note">无技能</p>
            )}
          </div>

          <div className="card-detail-section">
            <span className="card-detail-section-title">舞台小人与切入</span>
            <p className="card-detail-note">
              舞台小人：{manifest.stageChibi ? `官方服装（${manifest.stageChibi.assetCode}）` : "默认小人"}
            </p>
            {manifest.cutIn?.text && <p className="card-detail-note">切入台词：{manifest.cutIn.text}</p>}
            {voiceUrl && (
              <div className="card-editor-row">
                <OriginalButton tone="gray" className="card-btn-compact" onClick={toggleVoicePreview}>
                  {playingVoice ? "停止" : "试听语音"}
                </OriginalButton>
              </div>
            )}
          </div>

          <p className="card-detail-note">
            ※三维数值、技能、舞台小人与切入台词语音会随卡牌保存和导出；当前演出中不生效，将用于后续的编成与演出功能。
          </p>

          <div className="card-detail-actions">
            <OriginalButton tone="gray" onClick={onBack} disabled={busy}>返回列表</OriginalButton>
            <OriginalButton tone="gray" onClick={onEdit} disabled={busy}>编辑</OriginalButton>
            <OriginalButton tone="gray" onClick={onExport} disabled={busy}>导出</OriginalButton>
            <OriginalButton tone="gray" onClick={() => setConfirmDeleteOpen(true)} disabled={busy}>删除</OriginalButton>
          </div>
        </div>
      </div>

      {zoomed && fullArtUrl && (
        <div className="card-zoom-overlay" onClick={() => setZoomed(false)} role="dialog" aria-label="卡面放大预览">
          <img src={fullArtUrl} alt={formatCardDisplayName(manifest)} />
        </div>
      )}

      <OriginalChoiceDialog
        open={pendingSwitchVariant !== null}
        title="提示"
        message={"该形态没有透明立绘。\n切换后首页与结算将恢复为本地图片或默认图片，确定切换吗？"}
        onClose={() => setPendingSwitchVariant(null)}
        choices={[
          { label: "取消", action: () => setPendingSwitchVariant(null) },
          {
            label: "切换",
            tone: "pink",
            action: () => {
              const target = pendingSwitchVariant;
              setPendingSwitchVariant(null);
              if (target) onSwitchVariant(target);
            },
          },
        ]}
      />

      <OriginalChoiceDialog
        open={confirmDeleteOpen}
        title="警告"
        message={deleteMessage}
        onClose={() => setConfirmDeleteOpen(false)}
        choices={[
          { label: "取消", action: () => setConfirmDeleteOpen(false) },
          {
            label: "删除",
            tone: "pink",
            action: () => {
              setConfirmDeleteOpen(false);
              onDelete();
            },
          },
        ]}
      />
    </>
  );
}
