import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CARD_ATTRIBUTE_LABELS,
  CARD_SKILL_CATEGORY_LABELS,
  CARD_SORT_BY_LABELS,
  DEFAULT_MY_CARDS_FILTER,
  DEFAULT_OFFICIAL_CARDS_FILTER,
  MY_CARD_SORT_OPTIONS,
  OFFICIAL_BAND_METAS,
  OFFICIAL_CARD_SORT_OPTIONS,
  OFFICIAL_CHARACTER_NAMES,
  getCardBandCharacterKey,
  resolveBandName,
  type CardCategoryFilterState,
  type CardSkillCategory,
  type CardSortBy,
  type MyCardFilterState,
  type OfficialCardFilterState,
} from "../../cards/cardDisplayMeta";
import type { StoredCustomCard } from "../../cards/cardLibrary";
import type { CardAttribute, CardRarity } from "../../cards/manifest";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalFormButton } from "../OriginalFormParts";
import { MusicFilterHeading } from "../OriginalMusicFilterDialog";
import { OriginalRadioOptions } from "../OriginalRadioOptions";
import { OriginalRoundCaption } from "../OriginalSongDetailParts";
import { OriginalTransferDialog } from "../OriginalTransferDialog";
import { OriginalSprite } from "../OriginalUi";
import "./cardPages.css";

const ATTRIBUTES: readonly CardAttribute[] = ["powerful", "cool", "pure", "happy"];
const RARITIES: readonly CardRarity[] = [5, 4, 3, 2, 1];
const SKILL_CATEGORIES: readonly CardSkillCategory[] = [
  "score_up",
  "perfect_score_up",
  "life_recover",
  "judgment_upgrade",
  "damage_shield",
  "never_die",
  "none",
];

// Official character IDs grouped by band ID (matching official band rosters).
const BAND_CHARACTER_IDS: Readonly<Record<number, readonly number[]>> = Object.freeze({
  1: [1, 2, 3, 4, 5],
  2: [6, 7, 8, 9, 10],
  3: [11, 12, 13, 14, 15],
  4: [16, 17, 18, 19, 20],
  5: [21, 22, 23, 24, 25],
  18: [31, 32, 33, 34, 35],
  21: [26, 27, 28, 29, 30],
  45: [36, 37, 38, 39, 40],
});

const PINK_TINT = { r: 1, g: 59 / 255, b: 114 / 255 };
const DARK_TINT = { r: 0x50 / 255, g: 0x50 / 255, b: 0x50 / 255 };

function estimateLabelWidth(text: string): number {
  let units = 0;
  for (const ch of text) units += ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
  return Math.ceil(units * 22) + 12;
}

function truncateLabel(text: string, maxUnits: number): string {
  let units = 0;
  let out = "";
  for (const ch of text) {
    const w = ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
    if (units + w > maxUnits) return `${out}…`;
    units += w;
    out += ch;
  }
  return text;
}

function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function FoldIcon({ expanded, pink = false }: { expanded: boolean; pink?: boolean }) {
  return (
    <OriginalSprite
      atlas="menu"
      sprite={expanded ? "icon_minus" : "icon_plus"}
      scale={1}
      spriteType={0}
      tint={pink ? PINK_TINT : DARK_TINT}
      style={{
        width: 16,
        height: expanded ? 6 : 16,
        flex: "none",
        display: "block",
      }}
    />
  );
}

function SectionHeading({
  title,
  width,
  collapsible = false,
  expanded = true,
  onToggle,
}: {
  title: string;
  width: number;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  return (
    <div className="card-filter-section-bar">
      {width > 0 && (
        <div className="card-filter-heading-layer">
          <MusicFilterHeading kind="section" text={title} top={16} containerLeft={9} containerWidth={width} />
        </div>
      )}
      {collapsible && onToggle && (
        <button
          data-input-only=""
          type="button"
          className="card-filter-fold-btn"
          aria-expanded={expanded}
          aria-label={expanded ? `收起${title}` : `展开${title}`}
          onClick={onToggle}
        >
          <FoldIcon expanded={expanded} pink />
        </button>
      )}
    </div>
  );
}

export type MemberFilterDialogProps =
  | {
      readonly open: boolean;
      readonly category: "mine";
      readonly value: MyCardFilterState;
      readonly myCards: readonly StoredCustomCard[];
      readonly onApply: (next: MyCardFilterState) => void;
      readonly onClose: () => void;
    }
  | {
      readonly open: boolean;
      readonly category: "official";
      readonly value: OfficialCardFilterState;
      readonly myCards: readonly StoredCustomCard[];
      readonly onApply: (next: OfficialCardFilterState) => void;
      readonly onClose: () => void;
    };

export function MemberFilterDialog(props: MemberFilterDialogProps) {
  const { open, category, value, myCards, onClose } = props;
  const [draft, setDraft] = useState<CardCategoryFilterState<CardSortBy>>(value);
  const [charSectionOpen, setCharSectionOpen] = useState(true);
  const [expandedBands, setExpandedBands] = useState<Record<string, boolean>>({});
  const contentRef = useRef<HTMLDivElement>(null);
  const [sectionWidth, setSectionWidth] = useState(916);

  useEffect(() => {
    if (!open) return;
    setDraft(value);
    const nextExpanded: Record<string, boolean> = {};
    for (const band of OFFICIAL_BAND_METAS) {
      const ids = BAND_CHARACTER_IDS[band.bandId] ?? [];
      if (ids.some((id) => value.characters.includes(`official:${id}`))) {
        nextExpanded[`official:${band.bandId}`] = true;
      }
    }
    setExpandedBands(nextExpanded);
  }, [open, value]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = contentRef.current;
    if (!el) return;
    const measure = () => setSectionWidth(Math.max(240, Math.floor(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const customCharacterItems = useMemo(() => {
    if (category !== "mine") return [];
    const seen = new Map<string, { key: string; label: string }>();
    for (const card of myCards) {
      if (card.manifest.character.kind !== "custom") continue;
      const key = getCardBandCharacterKey(card.manifest.band, card.manifest.character);
      if (seen.has(key)) continue;
      const bandName = resolveBandName(card.manifest.band);
      seen.set(key, { key, label: `${card.manifest.character.name}（${bandName}）` });
    }
    return Array.from(seen.values());
  }, [category, myCards]);

  const sortOptions: readonly CardSortBy[] = category === "mine" ? MY_CARD_SORT_OPTIONS : OFFICIAL_CARD_SORT_OPTIONS;
  const sortLabels = useMemo(() => sortOptions.map((key) => CARD_SORT_BY_LABELS[key]), [sortOptions]);
  const sortIndex = Math.max(0, sortOptions.indexOf(draft.sortBy));

  const resetDraft = () => {
    const base = category === "mine" ? DEFAULT_MY_CARDS_FILTER : DEFAULT_OFFICIAL_CARDS_FILTER;
    setDraft({ ...base, keyword: draft.keyword });
  };

  const applyDraft = () => {
    if (props.category === "mine") {
      const sortBy = MY_CARD_SORT_OPTIONS.includes(draft.sortBy as MyCardFilterState["sortBy"])
        ? (draft.sortBy as MyCardFilterState["sortBy"])
        : DEFAULT_MY_CARDS_FILTER.sortBy;
      props.onApply({ ...draft, sortBy });
    } else {
      const sortBy = OFFICIAL_CARD_SORT_OPTIONS.includes(draft.sortBy as OfficialCardFilterState["sortBy"])
        ? (draft.sortBy as OfficialCardFilterState["sortBy"])
        : DEFAULT_OFFICIAL_CARDS_FILTER.sortBy;
      props.onApply({ ...draft, sortBy, selectedOnly: false });
    }
    onClose();
  };

  return (
    <OriginalTransferDialog open={open} title="成员显示" onClose={onClose}>
      <div className="transfer-body card-filter-transfer-body">
        <div className="card-filter-top-bar">
          <OriginalFormButton tone="gray" size="small" singleLine onClick={resetDraft}>
            恢复默认值
          </OriginalFormButton>
        </div>
        <div className="transfer-page card-filter-transfer-page">
          <div ref={contentRef} className="card-filter-content">

            {/* Section 1: 筛选 */}
            <section className="card-filter-section">
              <SectionHeading title="筛选" width={sectionWidth} />
              <div className="card-filter-row">
                <OriginalRoundCaption text="属性" />
                <div className="card-filter-check-grid">
                  {ATTRIBUTES.map((attr) => {
                    const checked = draft.attributes.includes(attr);
                    return (
                      <div key={attr} className="card-filter-attr-item">
                        <OriginalSprite
                          atlas="menu"
                          sprite={`icon_attribute_${attr}`}
                          scale={1}
                          spriteType={0}
                          style={{ width: 28, height: 28, flex: "none" }}
                        />
                        <OriginalCheckBox
                          label={CARD_ATTRIBUTE_LABELS[attr]}
                          checked={checked}
                          labelWidth={102}
                          onChange={() => setDraft({ ...draft, attributes: toggleValue(draft.attributes, attr) })}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="card-filter-row">
                <OriginalRoundCaption text="稀有度" />
                <div className="card-filter-check-grid">
                  {RARITIES.map((rarity) => (
                    <OriginalCheckBox
                      key={rarity}
                      label={`${rarity}★`}
                      checked={draft.rarities.includes(rarity)}
                      labelWidth={72}
                      onChange={() => setDraft({ ...draft, rarities: toggleValue(draft.rarities, rarity) })}
                    />
                  ))}
                </div>
              </div>
            </section>

            {/* Section 2: 角色筛选 */}
            <section className="card-filter-section">
              <SectionHeading
                title="角色筛选"
                width={sectionWidth}
                collapsible
                expanded={charSectionOpen}
                onToggle={() => setCharSectionOpen((prev) => !prev)}
              />
              {charSectionOpen && (
                <div className="card-filter-band-list">
                  {OFFICIAL_BAND_METAS.map((band) => {
                    const bandKey = `official:${band.bandId}`;
                    const charIds = BAND_CHARACTER_IDS[band.bandId] ?? [];
                    const charKeys = charIds.map((id) => `official:${id}`);
                    const selectedCount = charKeys.filter((key) => draft.characters.includes(key)).length;
                    const allSelected = charKeys.length > 0 && selectedCount === charKeys.length;
                    const isExpanded = Boolean(expandedBands[bandKey]);
                    return (
                      <div key={band.bandId} className="card-filter-band-box">
                        <div className="card-filter-band-head">
                          <button
                            data-input-only=""
                            type="button"
                            className="card-filter-band-toggle"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedBands((prev) => ({ ...prev, [bandKey]: !prev[bandKey] }))}
                          >
                            <span className="card-filter-band-icon" aria-hidden="true">
                              <FoldIcon expanded={isExpanded} />
                            </span>
                            <OriginalSprite
                              atlas="menu"
                              sprite={band.markSprite}
                              scale={1}
                              spriteType={0}
                              style={{ width: 28, height: 32, flex: "none" }}
                            />
                            <span className="card-filter-band-name">{band.name}</span>
                            {selectedCount > 0 && (
                              <span className="card-filter-band-count">{`已选 ${selectedCount}/${charKeys.length}`}</span>
                            )}
                          </button>
                          <OriginalFormButton
                            tone="gray"
                            size="small"
                            onClick={() => {
                              const nextChars = allSelected
                                ? draft.characters.filter((key) => !charKeys.includes(key))
                                : Array.from(new Set([...draft.characters, ...charKeys]));
                              setDraft({ ...draft, characters: nextChars });
                            }}
                          >
                            {allSelected ? "取消全选" : "选择全部"}
                          </OriginalFormButton>
                        </div>
                        {isExpanded && (
                          <div className="card-filter-band-members">
                            {charIds.map((id) => {
                              const charKey = `official:${id}`;
                              return (
                                <OriginalCheckBox
                                  key={id}
                                  label={OFFICIAL_CHARACTER_NAMES[id] ?? `#${id}`}
                                  checked={draft.characters.includes(charKey)}
                                  labelWidth={104}
                                  onChange={() => setDraft({ ...draft, characters: toggleValue(draft.characters, charKey) })}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {category === "mine" && customCharacterItems.length > 0 && (() => {
                    const customKey = "custom-group";
                    const allKeys = customCharacterItems.map((item) => item.key);
                    const selectedCount = allKeys.filter((key) => draft.characters.includes(key)).length;
                    const allSelected = selectedCount === allKeys.length;
                    const isExpanded = expandedBands[customKey] ?? true;
                    return (
                      <div className="card-filter-band-box">
                        <div className="card-filter-band-head">
                          <button
                            data-input-only=""
                            type="button"
                            className="card-filter-band-toggle"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedBands((prev) => ({ ...prev, [customKey]: !isExpanded }))}
                          >
                            <span className="card-filter-band-icon" aria-hidden="true">
                              <FoldIcon expanded={isExpanded} />
                            </span>
                            <span className="card-filter-band-name">自定义角色</span>
                            {selectedCount > 0 && (
                              <span className="card-filter-band-count">{`已选 ${selectedCount}/${allKeys.length}`}</span>
                            )}
                          </button>
                          <OriginalFormButton
                            tone="gray"
                            size="small"
                            onClick={() => {
                              const nextChars = allSelected
                                ? draft.characters.filter((key) => !allKeys.includes(key))
                                : Array.from(new Set([...draft.characters, ...allKeys]));
                              setDraft({ ...draft, characters: nextChars });
                            }}
                          >
                            {allSelected ? "取消全选" : "选择全部"}
                          </OriginalFormButton>
                        </div>
                        {isExpanded && (
                          <div className="card-filter-band-members">
                            {customCharacterItems.map((item) => {
                              const maxW = Math.max(220, Math.min(800, sectionWidth - 110));
                              const maxUnits = Math.max(10, Math.floor((maxW - 12) / 22));
                              const displayLabel = truncateLabel(item.label, maxUnits);
                              const labelW = Math.max(140, Math.min(maxW, estimateLabelWidth(displayLabel)));
                              return (
                                <div key={item.key} title={item.label} style={{ maxWidth: "100%" }}>
                                  <OriginalCheckBox
                                    label={displayLabel}
                                    checked={draft.characters.includes(item.key)}
                                    labelWidth={labelW}
                                    onChange={() => setDraft({ ...draft, characters: toggleValue(draft.characters, item.key) })}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </section>

            {/* Section 3: 限制条件 */}
            <section className="card-filter-section">
              <SectionHeading title="限制条件" width={sectionWidth} />
              <div className="card-filter-row">
                <OriginalRoundCaption text="技能" />
                <div className="card-filter-right-col">
                  <div className="card-filter-check-grid">
                    {SKILL_CATEGORIES.map((skillKey) => (
                      <OriginalCheckBox
                        key={skillKey}
                        label={CARD_SKILL_CATEGORY_LABELS[skillKey]}
                        checked={draft.skills.includes(skillKey)}
                        labelWidth={204}
                        onChange={() => setDraft({ ...draft, skills: toggleValue(draft.skills, skillKey) })}
                      />
                    ))}
                  </div>
                  {category === "mine" && (
                    <div className="card-filter-check-grid">
                      <OriginalCheckBox
                        label="仅看当前选用"
                        checked={draft.selectedOnly}
                        labelWidth={180}
                        onChange={(next) => setDraft({ ...draft, selectedOnly: next })}
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Section 4: 种类顺序 */}
            <section className="card-filter-section">
              <SectionHeading title="种类顺序" width={sectionWidth} />
              <div className="card-filter-radio-wrap">
                <OriginalRadioOptions
                  ariaLabel="排序方式"
                  options={sortLabels}
                  value={sortIndex}
                  columns={3}
                  widthMargin={240}
                  fontSize={20}
                  onChange={(index) => {
                    const picked = sortOptions[index];
                    if (picked) setDraft({ ...draft, sortBy: picked });
                  }}
                />
              </div>
            </section>
          </div>
        </div>
        <div className="transfer-actions">
          <OriginalFormButton tone="gray" onClick={onClose}>
            取消
          </OriginalFormButton>
          <OriginalFormButton tone="pink" onClick={applyDraft}>
            确定
          </OriginalFormButton>
        </div>
      </div>
    </OriginalTransferDialog>
  );
}
