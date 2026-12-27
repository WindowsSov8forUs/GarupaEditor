import { useMemo, useState } from "react";
import {
  CARD_ATTRIBUTE_LABELS,
  CARD_SKILL_CATEGORY_LABELS,
  CARD_SORT_LABELS,
  DEFAULT_CARD_FILTER_STATE,
  OFFICIAL_BAND_METAS,
  OFFICIAL_CHARACTER_NAMES,
  filterAndSortCustomCards,
  formatCardDisplayName,
  formatDeleteCardConfirmMessage,
  type CardFilterState,
  type CardSkillCategory,
  type CardSortKey,
} from "../../cards/cardDisplayMeta";
import type { BrokenCustomCard, StoredCustomCard } from "../../cards/cardLibrary";
import type { CardAttribute, CardRarity, CardVariant } from "../../cards/manifest";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalFormInput } from "../OriginalFormParts";
import { OriginalScrollPopupList, type OriginalScrollPopupOption } from "../OriginalScrollPopupList";
import { OriginalButton } from "../OriginalUi";
import { StandardModal } from "../StandardModal";
import { CardDetailView } from "./CardDetailView";
import { CardThumbnail } from "./CardThumbnail";
import { useCardMediaUrl } from "./useCardMediaUrl";
import "./cards.css";

const RARITY_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部稀有度" },
  ...[5, 4, 3, 2, 1].map((r) => ({ key: String(r), label: `★${r}` })),
];
const ATTRIBUTE_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部属性" },
  ...(["powerful", "cool", "pure", "happy"] as const).map((a) => ({ key: a, label: CARD_ATTRIBUTE_LABELS[a] })),
];
const BAND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部乐队" },
  ...OFFICIAL_BAND_METAS.map((b) => ({ key: String(b.bandId), label: b.name })),
  { key: "custom", label: "自定义乐队" },
];
const SKILL_OPTIONS: readonly OriginalScrollPopupOption[] = Object.entries(CARD_SKILL_CATEGORY_LABELS).map(([k, v]) => ({ key: k, label: v }));
const SORT_OPTIONS: readonly OriginalScrollPopupOption[] = Object.entries(CARD_SORT_LABELS).map(([k, v]) => ({ key: k, label: v }));

export interface CardLibraryModalProps {
  readonly open: boolean;
  readonly cards: readonly StoredCustomCard[];
  readonly brokenCards: readonly BrokenCustomCard[];
  readonly prefs: CardSelectionPreferences;
  readonly busy: boolean;
  readonly loading?: boolean;
  readonly officialImportAvailable: boolean;
  readonly onClose: () => void;
  readonly onUseLocalImage: () => void;
  readonly onOpenCreateCard: () => void;
  readonly onOpenOfficialImport: () => void;
  readonly onImportFiles: () => void;
  readonly onSwitchVariant: (cardId: string, variant: CardVariant) => void;
  readonly onToggleDisplayCard: (cardId: string) => void;
  readonly onToggleLightBackgroundCard: (cardId: string) => void;
  readonly onEditCard: (card: StoredCustomCard) => void;
  readonly onExportCard: (card: StoredCustomCard) => void;
  readonly onDeleteCard: (cardId: string) => void;
}

function CardLibraryItem({
  card,
  isDisplay,
  isLightBg,
  onSelect,
}: {
  readonly card: StoredCustomCard;
  readonly isDisplay: boolean;
  readonly isLightBg: boolean;
  readonly onSelect: () => void;
}) {
  const { manifest } = card;
  const activeVisuals = manifest.variants[manifest.activeVariant] ?? manifest.variants.after_training ?? manifest.variants.normal;
  const thumbUrl = useCardMediaUrl(card.cardId, activeVisuals?.squareThumb.sha256);
  const emblemUrl = useCardMediaUrl(card.cardId, manifest.band.kind === "custom" ? manifest.band.emblem?.sha256 : undefined);
  const displayName = formatCardDisplayName(manifest);
  const totalPower = manifest.stats.performance + manifest.stats.technique + manifest.stats.visual;

  return (
    <button data-input-only="" type="button" className="card-library-item" onClick={onSelect}>
      <CardThumbnail
        artUrl={thumbUrl}
        alt={displayName}
        rarity={manifest.rarity}
        attribute={manifest.attribute}
        band={manifest.band}
        customBandEmblemUrl={emblemUrl}
        variant={manifest.activeVariant}
        size={120}
        isDisplayCard={isDisplay}
        isLightBackgroundCard={isLightBg}
      />
      <span className="card-library-item-title">{displayName}</span>
      <span className="card-library-item-meta">综合能力 {totalPower}</span>
    </button>
  );
}

export function CardLibraryModal({
  open,
  cards,
  brokenCards,
  prefs,
  busy,
  loading = false,
  officialImportAvailable,
  onClose,
  onUseLocalImage,
  onOpenCreateCard,
  onOpenOfficialImport,
  onImportFiles,
  onSwitchVariant,
  onToggleDisplayCard,
  onToggleLightBackgroundCard,
  onEditCard,
  onExportCard,
  onDeleteCard,
}: CardLibraryModalProps) {
  const [filter, setFilter] = useState<CardFilterState>(DEFAULT_CARD_FILTER_STATE);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [confirmDeleteBrokenId, setConfirmDeleteBrokenId] = useState<string | null>(null);

  const selectedCard = useMemo(
    () => (selectedCardId ? cards.find((item) => item.cardId === selectedCardId) ?? null : null),
    [cards, selectedCardId],
  );

  const characterOptions = useMemo<OriginalScrollPopupOption[]>(() => {
    const map = new Map<string, string>();
    for (const card of cards) {
      const ch = card.manifest.character;
      if (ch.kind === "official") map.set(`official:${ch.characterId}`, OFFICIAL_CHARACTER_NAMES[ch.characterId] ?? `#${ch.characterId}`);
      else map.set(`custom:${ch.name}`, ch.name);
    }
    return [
      { key: "", label: "全部角色" },
      ...Array.from(map.entries())
        .sort((a, b) => a[1].localeCompare(b[1], "zh-CN"))
        .map(([key, label]) => ({ key, label })),
    ];
  }, [cards]);

  const filteredCards = useMemo(
    () => filterAndSortCustomCards(cards, filter, prefs),
    [cards, filter, prefs],
  );

  const bandValue = filter.bandIds[0] === undefined ? "" : String(filter.bandIds[0]);

  return (
    <>
      <StandardModal
        open={open}
        title="卡牌库"
        cardClassName="card-library-modal"
        bodyClassName="card-library-body"
        onClose={selectedCard ? () => setSelectedCardId(null) : onClose}
        closeLabel={selectedCard ? "返回列表" : "关闭"}
        closeDisabled={busy}
        hideCloseAction={Boolean(selectedCard)}
      >
        {selectedCard ? (
          <CardDetailView
            card={selectedCard}
            prefs={prefs}
            busy={busy}
            onBack={() => setSelectedCardId(null)}
            onSwitchVariant={(variant) => onSwitchVariant(selectedCard.cardId, variant)}
            onToggleDisplayCard={() => onToggleDisplayCard(selectedCard.cardId)}
            onToggleLightBackgroundCard={() => onToggleLightBackgroundCard(selectedCard.cardId)}
            onEdit={() => onEditCard(selectedCard)}
            onExport={() => onExportCard(selectedCard)}
            onDelete={() => {
              onDeleteCard(selectedCard.cardId);
              setSelectedCardId(null);
            }}
          />
        ) : (
          <>
            <div className="card-library-toolbar">
              <OriginalButton tone="gray" disabled={busy} onClick={onUseLocalImage}>使用本地图片</OriginalButton>
              <OriginalButton tone="pink" disabled={busy} onClick={onOpenCreateCard}>新建卡牌</OriginalButton>
              <OriginalButton
                tone="gray"
                disabled={busy || !officialImportAvailable}
                onClick={onOpenOfficialImport}
              >
                导入官方卡牌
              </OriginalButton>
              <OriginalButton tone="gray" disabled={busy} onClick={onImportFiles}>导入文件</OriginalButton>
              {!officialImportAvailable && (
                <span className="card-library-web-hint">网页版暂不支持导入官方卡牌，请使用桌面版。</span>
              )}
            </div>

            <div className="card-library-filters" aria-label="筛选">
              <div className="card-library-search-box">
                <OriginalFormInput
                  aria-label="搜索卡牌"
                  placeholder="搜索称号、角色、乐队或技能"
                  value={filter.keyword}
                  onChange={(event) => setFilter((prev) => ({ ...prev, keyword: event.target.value }))}
                />
              </div>
              <OriginalScrollPopupList
                label="稀有度"
                width={216}
                oneLine
                options={RARITY_OPTIONS}
                value={filter.rarities[0] === undefined ? "" : String(filter.rarities[0])}
                onChange={(raw) => setFilter((prev) => ({ ...prev, rarities: raw === "" ? [] : [Number(raw) as CardRarity] }))}
              />
              <OriginalScrollPopupList
                label="属性"
                width={216}
                oneLine
                options={ATTRIBUTE_OPTIONS}
                value={filter.attributes[0] ?? ""}
                onChange={(raw) => setFilter((prev) => ({ ...prev, attributes: raw === "" ? [] : [raw as CardAttribute] }))}
              />
              <OriginalScrollPopupList
                label="乐队"
                width={284}
                oneLine
                options={BAND_OPTIONS}
                value={bandValue}
                onChange={(raw) => setFilter((prev) => ({
                  ...prev,
                  bandIds: raw === "" ? [] : [raw === "custom" ? "custom" : Number(raw)],
                }))}
              />
              {characterOptions.length > 1 && (
                <OriginalScrollPopupList
                  label="角色"
                  width={220}
                  oneLine
                  options={characterOptions}
                  value={filter.characterKey}
                  onChange={(characterKey) => setFilter((prev) => ({ ...prev, characterKey }))}
                />
              )}
              <OriginalScrollPopupList
                label="技能"
                width={240}
                oneLine
                options={SKILL_OPTIONS}
                value={filter.skillCategory}
                onChange={(val) => setFilter((prev) => ({ ...prev, skillCategory: val as CardSkillCategory | "all" }))}
              />
              <OriginalScrollPopupList
                label="排序"
                width={216}
                oneLine
                options={SORT_OPTIONS}
                value={filter.sortKey}
                onChange={(val) => setFilter((prev) => ({ ...prev, sortKey: val as CardSortKey }))}
              />
              <OriginalButton
                tone="gray"
                className="card-btn-compact"
                onClick={() => setFilter((prev) => ({ ...prev, sortOrder: prev.sortOrder === "desc" ? "asc" : "desc" }))}
              >
                {filter.sortOrder === "desc" ? "降序" : "升序"}
              </OriginalButton>
              <OriginalCheckBox
                label="仅看当前选用"
                labelWidth={150}
                checked={filter.selectedOnly}
                onChange={(selectedOnly) => setFilter((prev) => ({ ...prev, selectedOnly }))}
              />
              <OriginalButton
                tone="gray"
                className="card-btn-compact"
                onClick={() => setFilter(DEFAULT_CARD_FILTER_STATE)}
              >
                恢复默认值
              </OriginalButton>
            </div>

            {loading && cards.length === 0 && brokenCards.length === 0 ? (
              <div className="card-library-empty">
                {"正在加载卡牌库……"}
              </div>
            ) : cards.length === 0 && brokenCards.length === 0 ? (
              <div className="card-library-empty">
                {"还没有保存的卡牌。\n可新建卡牌、导入官方卡牌，或导入 .gccard 文件。"}
              </div>
            ) : filteredCards.length === 0 && brokenCards.length === 0 ? (
              <div className="card-library-empty">
                {"未找到匹配的卡牌，可尝试更换关键词或筛选条件。"}
              </div>
            ) : (
              <div className="card-library-grid" role="list">
                {filteredCards.map((card) => (
                  <CardLibraryItem
                    key={card.cardId}
                    card={card}
                    isDisplay={prefs.displayCardId === card.cardId}
                    isLightBg={prefs.lightBackgroundCardId === card.cardId}
                    onSelect={() => setSelectedCardId(card.cardId)}
                  />
                ))}
                {brokenCards.map((item) => (
                  <div key={item.cardId} className="card-library-item is-broken" role="listitem">
                    <span className="card-library-item-title" style={{ color: "#a93b5c", fontWeight: 600 }}>无法读取的卡牌</span>
                    <span className="card-library-item-meta">{item.reason}</span>
                    <OriginalButton
                      tone="gray"
                      className="card-btn-compact"
                      disabled={busy}
                      onClick={() => setConfirmDeleteBrokenId(item.cardId)}
                    >
                      删除
                    </OriginalButton>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </StandardModal>

      <OriginalChoiceDialog
        open={confirmDeleteBrokenId !== null}
        title="警告"
        message={confirmDeleteBrokenId ? formatDeleteCardConfirmMessage(prefs.displayCardId === confirmDeleteBrokenId, prefs.lightBackgroundCardId === confirmDeleteBrokenId) : ""}
        onClose={() => setConfirmDeleteBrokenId(null)}
        choices={[
          { label: "取消", action: () => setConfirmDeleteBrokenId(null) },
          {
            label: "删除",
            tone: "pink",
            action: () => {
              const target = confirmDeleteBrokenId;
              setConfirmDeleteBrokenId(null);
              if (target) onDeleteCard(target);
            },
          },
        ]}
      />
    </>
  );
}
