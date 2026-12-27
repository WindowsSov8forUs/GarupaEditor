import type { CardSelectionPreferences } from "../app/editorSettingsSnapshot";
import type { StoredCustomCard } from "./cardLibrary";
import type {
  CardAttribute,
  CardBand,
  CardCharacter,
  CardRarity,
  CardSkill,
  CardVariant,
  CustomCardManifest,
} from "./manifest";

export interface OfficialBandMeta {
  readonly bandId: number;
  readonly name: string;
  readonly markSprite: string;
}

/** Official 8 bands matching SituationUtility.GetBandSpriteName (card-face-and-thumbnail-10-2-4/README.md). */
export const OFFICIAL_BAND_METAS: readonly OfficialBandMeta[] = Object.freeze([
  { bandId: 1, name: "Poppin'Party", markSprite: "bandmark_popipa" },
  { bandId: 2, name: "Afterglow", markSprite: "bandmark_after" },
  { bandId: 3, name: "Hello, Happy World!", markSprite: "bandmark_harohapi" },
  { bandId: 4, name: "Pastel*Palettes", markSprite: "bandmark_paspale" },
  { bandId: 5, name: "Roselia", markSprite: "bandmark_roselia" },
  { bandId: 18, name: "RAISE A SUILEN", markSprite: "bandmark_raiseasuilen" },
  { bandId: 21, name: "Morfonica", markSprite: "bandmark_morfonica" },
  { bandId: 45, name: "MyGO!!!!!", markSprite: "bandmark_mygo" },
]);

const BAND_META_BY_ID = new Map(OFFICIAL_BAND_METAS.map((item) => [item.bandId, item]));

export const OFFICIAL_CHARACTER_NAMES: Readonly<Record<number, string>> = Object.freeze({
  1: "户山香澄", 2: "花园多惠", 3: "牛込里美", 4: "山吹沙绫", 5: "市谷有咲",
  6: "美竹兰", 7: "青叶摩卡", 8: "上原绯玛丽", 9: "宇田川巴", 10: "羽泽鸫",
  11: "弦卷心", 12: "濑田薰", 13: "北泽育美", 14: "松原花音", 15: "奥泽美咲",
  16: "丸山彩", 17: "冰川日菜", 18: "白鹭千圣", 19: "大和麻弥", 20: "若宫伊芙",
  21: "凑友希那", 22: "冰川纱夜", 23: "今井莉莎", 24: "宇田川亚子", 25: "白金燐子",
  26: "仓田真白", 27: "桐谷透子", 28: "广町七深", 29: "二叶筑紫", 30: "八潮瑠唯",
  31: "和奏瑞依", 32: "朝日六花", 33: "佐藤益木", 34: "鳰原令王那", 35: "珠手知由",
  36: "高松灯", 37: "千早爱音", 38: "要乐奈", 39: "长崎爽世", 40: "椎名立希",
});

export const CARD_ATTRIBUTE_LABELS: Readonly<Record<CardAttribute, string>> = Object.freeze({
  powerful: "POWERFUL",
  cool: "COOL",
  pure: "PURE",
  happy: "HAPPY",
});

export const CARD_SKILL_CATEGORY_LABELS = Object.freeze({
  none: "无技能",
  score_up: "得分提升",
  perfect_score_up: "附带条件得分提升",
  life_recover: "生命回复",
  judgment_upgrade: "判定强化",
  damage_shield: "生命减少无效",
  never_die: "生命值 0 回避",
} as const);

export type CardSkillCategory = keyof typeof CARD_SKILL_CATEGORY_LABELS;

export type CardSortKey =
  | "addedAt"
  | "updatedAt"
  | "rarity"
  | "totalPower"
  | "performance"
  | "technique"
  | "visual";

export const CARD_SORT_LABELS: Readonly<Record<CardSortKey, string>> = Object.freeze({
  addedAt: "最近添加",
  updatedAt: "最近修改",
  rarity: "稀有度",
  totalPower: "综合能力",
  performance: "演出",
  technique: "技巧",
  visual: "形象",
});

export interface CardFilterState {
  readonly keyword: string;
  readonly rarities: readonly CardRarity[];
  readonly attributes: readonly CardAttribute[];
  readonly bandIds: readonly (number | "custom")[];
  readonly characterKey: string; // "" = all, "official:<id>", "custom:<name>"
  readonly skillCategory: CardSkillCategory | "all";
  readonly selectedOnly: boolean;
  readonly sortKey: CardSortKey;
  readonly sortOrder: "asc" | "desc";
}

export const DEFAULT_CARD_FILTER_STATE: CardFilterState = Object.freeze({
  keyword: "",
  rarities: [],
  attributes: [],
  bandIds: [],
  characterKey: "",
  skillCategory: "all",
  selectedOnly: false,
  sortKey: "addedAt",
  sortOrder: "desc",
});

export function getRarityFrameSprite(rarity: CardRarity, attribute: CardAttribute): string {
  switch (rarity) {
    case 1: return `frame_n_${attribute}`;
    case 2: return "frame_r_silver";
    case 3: return "frame_s_gold";
    case 4: return "frame_ss_rainbow";
    case 5: return "frame_ur_orange";
  }
}

export function getStarSprite(variant: CardVariant): string {
  return variant === "after_training" ? "icon_rarity_rainbow" : "icon_rarity_yellow";
}

export function getAttributeSprite(attribute: CardAttribute): string {
  return `icon_attribute_${attribute}`;
}

export function getBandMarkSprite(band: CardBand): string | null {
  if (band.kind !== "official") return null;
  return BAND_META_BY_ID.get(band.bandId)?.markSprite ?? null;
}

export function resolveBandName(
  band: CardBand,
  overrides?: Readonly<Record<number, string>>,
): string {
  if (band.kind === "custom") return band.name;
  return overrides?.[band.bandId] ?? BAND_META_BY_ID.get(band.bandId)?.name ?? `乐队 #${band.bandId}`;
}

export function resolveCharacterName(
  character: CardCharacter,
  overrides?: Readonly<Record<number, string>>,
): string {
  if (character.kind === "custom") return character.name;
  return overrides?.[character.characterId] ?? OFFICIAL_CHARACTER_NAMES[character.characterId] ?? `角色 #${character.characterId}`;
}

export function formatCardDisplayName(
  manifest: Pick<CustomCardManifest, "title" | "character">,
  characterOverrides?: Readonly<Record<number, string>>,
): string {
  const name = resolveCharacterName(manifest.character, characterOverrides);
  const title = manifest.title.trim();
  return title ? `[${title}]${name}` : name;
}

export function getCardCharacterKey(character: CardCharacter): string {
  return character.kind === "official" ? `official:${character.characterId}` : `custom:${character.name}`;
}

export function getCardTotalPower(stats: { performance: number; technique: number; visual: number }): number {
  return stats.performance + stats.technique + stats.visual;
}

export function getCardSkillCategories(skill: CardSkill | undefined): CardSkillCategory[] {
  if (!skill) return ["none"];
  const cats = new Set<CardSkillCategory>();
  if (skill.onceEffects?.some((effect) => effect.kind === "life_delta" && effect.value > 0)) {
    cats.add("life_recover");
  }
  for (const effect of skill.timedEffects) {
    if (effect.kind === "score_up") {
      if (effect.condition.kind === "always" && !effect.greatOrBelow && !effect.perfectStack && !effect.unificationBonus) {
        cats.add("score_up");
      } else {
        cats.add("perfect_score_up");
      }
    } else if (effect.kind === "judgment_upgrade") {
      cats.add("judgment_upgrade");
    } else if (effect.kind === "damage_shield") {
      cats.add("damage_shield");
    } else if (effect.kind === "never_die") {
      cats.add("never_die");
    }
  }
  return Array.from(cats);
}

export function hasStandingTrim(manifest: CustomCardManifest, variant: CardVariant = manifest.activeVariant): boolean {
  return Boolean(manifest.variants[variant]?.standingTrim);
}

export function isDualVariantCard(manifest: CustomCardManifest): boolean {
  return Boolean(manifest.variants.normal && manifest.variants.after_training);
}

export function filterAndSortCustomCards(
  items: readonly StoredCustomCard[],
  filter: CardFilterState,
  prefs: CardSelectionPreferences,
  names?: {
    readonly bands?: Readonly<Record<number, string>>;
    readonly characters?: Readonly<Record<number, string>>;
  },
): StoredCustomCard[] {
  const kw = filter.keyword.trim().toLowerCase();
  const filtered = items.filter((item) => {
    const m = item.manifest;
    if (filter.selectedOnly && item.cardId !== prefs.displayCardId && item.cardId !== prefs.lightBackgroundCardId) {
      return false;
    }
    if (filter.rarities.length > 0 && !filter.rarities.includes(m.rarity)) return false;
    if (filter.attributes.length > 0 && !filter.attributes.includes(m.attribute)) return false;
    if (filter.bandIds.length > 0) {
      const bandKey: number | "custom" = m.band.kind === "official" ? m.band.bandId : "custom";
      if (!filter.bandIds.includes(bandKey)) return false;
    }
    if (filter.characterKey && getCardCharacterKey(m.character) !== filter.characterKey) return false;
    if (filter.skillCategory !== "all" && !getCardSkillCategories(m.skill).includes(filter.skillCategory)) return false;
    if (kw) {
      const haystack = [
        m.title,
        resolveCharacterName(m.character, names?.characters),
        resolveBandName(m.band, names?.bands),
        m.skill?.name ?? "",
        m.skill?.description ?? "",
      ].join(" ").toLowerCase();
      if (!haystack.includes(kw)) return false;
    }
    return true;
  });

  const sign = filter.sortOrder === "asc" ? 1 : -1;
  return filtered.slice().sort((left, right) => {
    const valueOf = (card: StoredCustomCard): number => {
      switch (filter.sortKey) {
        case "addedAt": return card.addedAt;
        case "updatedAt": return card.updatedAt;
        case "rarity": return card.manifest.rarity;
        case "totalPower": return getCardTotalPower(card.manifest.stats);
        case "performance": return card.manifest.stats.performance;
        case "technique": return card.manifest.stats.technique;
        case "visual": return card.manifest.stats.visual;
      }
    };
    const diff = valueOf(left) - valueOf(right);
    if (diff !== 0) return diff * sign;
    const updatedDiff = right.updatedAt - left.updatedAt;
    if (updatedDiff !== 0) return updatedDiff;
    return left.cardId.localeCompare(right.cardId);
  });
}

export function formatDeleteCardConfirmMessage(isDisplay: boolean, isLightBg: boolean): string {
  if (isDisplay && isLightBg) {
    return "这张卡牌正在用作展示图片与轻量背景，删除后将分别恢复为原有图片与皮肤背景。\n删除后无法恢复，确定删除吗？";
  }
  if (isDisplay) {
    return "这张卡牌正在用作展示图片，删除后将恢复为本地图片或默认图片。\n删除后无法恢复，确定删除吗？";
  }
  if (isLightBg) {
    return "这张卡牌正在用作轻量背景，删除后将改为显示演出皮肤设定中的背景。\n删除后无法恢复，确定删除吗？";
  }
  return "确定删除这张卡牌吗？删除后无法恢复。";
}

export type CardPageCategory = "mine" | "official";

export type MyCardSortBy =
  | "total"
  | "performance"
  | "technique"
  | "visual"
  | "rarity"
  | "addedAt"
  | "updatedAt";

export type OfficialCardSortBy =
  | "total"
  | "performance"
  | "technique"
  | "visual"
  | "rarity"
  | "releaseOrder"
  | "situationId";

export type CardSortBy = MyCardSortBy | OfficialCardSortBy;

export const CARD_SORT_BY_LABELS: Readonly<Record<CardSortBy, string>> = Object.freeze({
  total: "综合能力",
  performance: "演出",
  technique: "技巧",
  visual: "形象",
  rarity: "稀有度",
  addedAt: "最近添加",
  updatedAt: "最近修改",
  releaseOrder: "发布顺序",
  situationId: "卡牌编号",
});

export const MY_CARD_SORT_OPTIONS: readonly MyCardSortBy[] = Object.freeze([
  "total",
  "performance",
  "technique",
  "visual",
  "rarity",
  "addedAt",
  "updatedAt",
]);

export const OFFICIAL_CARD_SORT_OPTIONS: readonly OfficialCardSortBy[] = Object.freeze([
  "total",
  "performance",
  "technique",
  "visual",
  "rarity",
  "releaseOrder",
  "situationId",
]);

export interface CardCategoryFilterState<TSort extends CardSortBy = CardSortBy> {
  readonly keyword: string;
  readonly attributes: readonly CardAttribute[];
  readonly rarities: readonly CardRarity[];
  readonly characters: readonly string[];
  readonly skills: readonly CardSkillCategory[];
  readonly selectedOnly: boolean;
  readonly sortBy: TSort;
  readonly sortDirection: "desc" | "asc";
}

export type MyCardFilterState = CardCategoryFilterState<MyCardSortBy>;
export type OfficialCardFilterState = CardCategoryFilterState<OfficialCardSortBy>;

export const DEFAULT_MY_CARDS_FILTER: MyCardFilterState = Object.freeze({
  keyword: "",
  attributes: [],
  rarities: [],
  characters: [],
  skills: [],
  selectedOnly: false,
  sortBy: "addedAt",
  sortDirection: "desc",
});

export const DEFAULT_OFFICIAL_CARDS_FILTER: OfficialCardFilterState = Object.freeze({
  keyword: "",
  attributes: [],
  rarities: [],
  characters: [],
  skills: [],
  selectedOnly: false,
  sortBy: "releaseOrder",
  sortDirection: "desc",
});

export function getCardBandCharacterKey(band: CardBand, character: CardCharacter): string {
  if (character.kind === "official") return `official:${character.characterId}`;
  const bandKey = band.kind === "official" ? `o:${band.bandId}` : `c:${band.name}`;
  return `custom:${bandKey}:${character.name}`;
}

export function hasActiveCardFilters(filter: CardCategoryFilterState<CardSortBy>, category: CardPageCategory): boolean {
  return filter.attributes.length > 0
    || filter.rarities.length > 0
    || filter.characters.length > 0
    || filter.skills.length > 0
    || (category === "mine" && filter.selectedOnly);
}

export function getCardBadgeValue(
  stats: { readonly performance: number; readonly technique: number; readonly visual: number },
  sortBy: CardSortBy,
): number {
  switch (sortBy) {
    case "performance": return stats.performance;
    case "technique": return stats.technique;
    case "visual": return stats.visual;
    default: return getCardTotalPower(stats);
  }
}

export function getCardSelectionStatusText(isDisplay: boolean, isLightBg: boolean): string | null {
  if (isDisplay && isLightBg) return "展示・背景";
  if (isDisplay) return "展示中";
  if (isLightBg) return "背景中";
  return null;
}

export function filterAndSortMyCards(
  items: readonly StoredCustomCard[],
  filter: MyCardFilterState,
  prefs: CardSelectionPreferences,
  names?: {
    readonly bands?: Readonly<Record<number, string>>;
    readonly characters?: Readonly<Record<number, string>>;
  },
): StoredCustomCard[] {
  const kw = filter.keyword.trim().toLowerCase();
  const filtered = items.filter((item) => {
    const m = item.manifest;
    if (filter.selectedOnly && item.cardId !== prefs.displayCardId && item.cardId !== prefs.lightBackgroundCardId) {
      return false;
    }
    if (filter.attributes.length > 0 && !filter.attributes.includes(m.attribute)) return false;
    if (filter.rarities.length > 0 && !filter.rarities.includes(m.rarity)) return false;
    if (filter.characters.length > 0 && !filter.characters.includes(getCardBandCharacterKey(m.band, m.character))) {
      return false;
    }
    if (filter.skills.length > 0) {
      const cats = getCardSkillCategories(m.skill);
      if (!filter.skills.some((selected) => cats.includes(selected))) return false;
    }
    if (kw) {
      const haystack = [
        m.title,
        resolveCharacterName(m.character, names?.characters),
        resolveBandName(m.band, names?.bands),
        m.skill?.name ?? "",
        m.skill?.description ?? "",
      ].join(" ").toLowerCase();
      if (!haystack.includes(kw)) return false;
    }
    return true;
  });

  const sign = filter.sortDirection === "asc" ? 1 : -1;
  return filtered.slice().sort((left, right) => {
    const valueOf = (card: StoredCustomCard): number => {
      switch (filter.sortBy) {
        case "performance": return card.manifest.stats.performance;
        case "technique": return card.manifest.stats.technique;
        case "visual": return card.manifest.stats.visual;
        case "rarity": return card.manifest.rarity;
        case "updatedAt": return card.updatedAt;
        case "addedAt":
          return card.addedAt;
        case "total":
          return getCardTotalPower(card.manifest.stats);
      }
    };
    const diff = valueOf(left) - valueOf(right);
    if (diff !== 0) return diff * sign;
    const totalDiff = getCardTotalPower(right.manifest.stats) - getCardTotalPower(left.manifest.stats);
    if (totalDiff !== 0) return totalDiff;
    const updatedDiff = right.updatedAt - left.updatedAt;
    if (updatedDiff !== 0) return updatedDiff;
    return left.cardId.localeCompare(right.cardId);
  });
}
