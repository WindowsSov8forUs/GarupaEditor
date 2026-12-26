import type { CardRarity, CardStats } from "./manifest";

export interface OfficialSituationParameterRow {
  readonly situationId?: number;
  readonly level?: number;
  readonly performance?: number;
  readonly technique?: number;
  readonly visual?: number;
}

export interface OfficialEpisodeRow {
  readonly appendPerformance?: number;
  readonly appendTechnique?: number;
  readonly appendVisual?: number;
}

export interface OfficialTrainingRow {
  readonly trainingPerformance?: number;
  readonly trainingTechnique?: number;
  readonly trainingVisual?: number;
  readonly trainingLevelLimit?: number;
}

export interface OfficialLimitBreakRow {
  readonly rarity?: number;
  readonly rank?: number;
  readonly risePerformance?: number;
  /** Upstream protobuf schema keeps the typo `riseTechniue` across JP/CN/TW/EN. */
  readonly riseTechniue?: number;
  readonly riseVisual?: number;
}

export interface OfficialSituationStatsInput {
  readonly rarity: number;
  readonly parameterMap?: Readonly<Record<string, OfficialSituationParameterRow>>;
  readonly training?: OfficialTrainingRow | null;
  readonly episodes?: { readonly entries?: readonly OfficialEpisodeRow[] } | null;
}

/** Fallback total full-limit-break bonuses per stat for rarities 1..5 (4 ranks each). */
export const FULL_LIMIT_BREAK_BONUS_BY_RARITY: Readonly<Record<CardRarity, number>> = Object.freeze({
  1: 200,
  2: 400,
  3: 600,
  4: 800,
  5: 1000,
});

export interface OfficialStatsOptions {
  readonly includeFullLimitBreak?: boolean;
  readonly limitBreakRows?: readonly OfficialLimitBreakRow[];
}

export function maxLevelParameterRow(
  parameterMap: Readonly<Record<string, OfficialSituationParameterRow>> | undefined,
): OfficialSituationParameterRow {
  if (!parameterMap) throw new Error("官方卡牌缺少 parameterMap 数值表。");
  let bestLevel = -1;
  let bestRow: OfficialSituationParameterRow | undefined;
  for (const [key, row] of Object.entries(parameterMap)) {
    const level = typeof row.level === "number" && row.level > 0 ? row.level : Number(key);
    if (!Number.isSafeInteger(level) || level <= 0) continue;
    if (level > bestLevel) {
      bestLevel = level;
      bestRow = row;
    }
  }
  if (!bestRow) throw new Error("官方卡牌 parameterMap 为空或无有效等级项。");
  return bestRow;
}

export function computeOfficialCardStats(
  situation: OfficialSituationStatsInput,
  options: OfficialStatsOptions = {},
): CardStats {
  const rarity = situation.rarity;
  if (!Number.isInteger(rarity) || rarity < 1 || rarity > 5) {
    throw new Error(`无效的官方卡牌星级：${String(rarity)}`);
  }
  const base = maxLevelParameterRow(situation.parameterMap);
  let performance = base.performance ?? 0;
  let technique = base.technique ?? 0;
  let visual = base.visual ?? 0;

  if (situation.training) {
    performance += situation.training.trainingPerformance ?? 0;
    technique += situation.training.trainingTechnique ?? 0;
    visual += situation.training.trainingVisual ?? 0;
  }

  for (const episode of situation.episodes?.entries ?? []) {
    performance += episode.appendPerformance ?? 0;
    technique += episode.appendTechnique ?? 0;
    visual += episode.appendVisual ?? 0;
  }

  if (options.includeFullLimitBreak === true) {
    const rows = options.limitBreakRows?.filter((row) => row.rarity === rarity);
    if (rows && rows.length > 0) {
      for (const row of rows) {
        performance += row.risePerformance ?? 0;
        technique += row.riseTechniue ?? 0;
        visual += row.riseVisual ?? 0;
      }
    } else {
      const bonus = FULL_LIMIT_BREAK_BONUS_BY_RARITY[rarity as CardRarity];
      performance += bonus;
      technique += bonus;
      visual += bonus;
    }
  }

  return { performance, technique, visual };
}

/** Median full-nurture (without limit break) stat value per axis by rarity. */
export const STANDARD_CARD_STATS_BY_RARITY: Readonly<Record<CardRarity, number>> = Object.freeze({
  1: 2630,
  2: 5370,
  3: 10030,
  4: 11360,
  5: 11890,
});

export function standardCardStatsForRarity(rarity: CardRarity): CardStats {
  const value = STANDARD_CARD_STATS_BY_RARITY[rarity];
  return { performance: value, technique: value, visual: value };
}
