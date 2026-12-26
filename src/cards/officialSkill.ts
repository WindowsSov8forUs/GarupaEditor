import {
  CARD_ATTRIBUTES,
  type CardAttribute,
  type CardSkill,
  type OnceEffect,
  type TimedEffect,
  type UnificationBonus,
} from "./manifest";

export interface OfficialSkillRow {
  readonly skillId: number;
  readonly skillLevel?: number;
  readonly duration?: number;
  readonly simpleDescription?: string;
  readonly description?: string;
}

export interface OfficialSkillActivateEffectRow {
  readonly skillId: number;
  readonly skillLevel?: number;
  readonly seq?: number;
  readonly colorDescription?: string;
  readonly activateEffectType?: string;
  readonly activateEffectValueType?: string;
  readonly activateCondition?: string;
  readonly activateEffectValue?: number;
  readonly activateConditionLife?: number;
  readonly unificationActivateEffectValue?: number;
  readonly unificationActivateConditionType?: string;
  readonly unificationActivateConditionBandId?: number;
  readonly activateEffectMaxValue?: number;
  readonly activateEffectStackValue?: number;
}

export interface OfficialSkillOnceEffectRow {
  readonly skillId: number;
  readonly skillLevel?: number;
  readonly colorDescription?: string;
  readonly onceEffectType?: string;
  readonly onceEffectValueType?: string;
  readonly onceEffectValue?: number;
  readonly onceEffectConditionLifeType?: string;
  readonly onceEffectConditionLife?: number;
}

function parseUnificationBonus(row: OfficialSkillActivateEffectRow, skillId: number): UnificationBonus | undefined {
  const boostPct = row.unificationActivateEffectValue;
  if (boostPct === undefined || boostPct === 0) return undefined;
  const bandId = row.unificationActivateConditionBandId;
  if (bandId !== undefined && bandId > 0) {
    return { condition: "same_band", bandId, boostPct };
  }
  const attrRaw = row.unificationActivateConditionType?.trim().toLowerCase();
  if (attrRaw && (CARD_ATTRIBUTES as readonly string[]).includes(attrRaw)) {
    return { condition: "same_attribute", attribute: attrRaw as CardAttribute, boostPct };
  }
  throw new Error(`官方技能 #${skillId} 存在无法识别的统一条件：band=${String(bandId)}, type=${String(row.unificationActivateConditionType)}`);
}

function formatDuration(durationSec: number, actColor: string | undefined): string {
  if (actColor && actColor.trim().length > 0) return actColor.trim();
  return Number.isInteger(durationSec) ? `${durationSec}.0` : String(durationSec);
}

function formatDescription(
  template: string,
  durationText: string,
  onceRow: OfficialSkillOnceEffectRow | undefined,
): string {
  if (onceRow) {
    const onceText = onceRow.colorDescription?.trim() || String(onceRow.onceEffectValue ?? 0);
    return template.split("{0}").join(onceText).split("{1}").join(durationText);
  }
  return template.split("{0}").join(durationText);
}

/**
 * Converts one official skill at `targetLevel` (defaults to SLv.5) into the frozen CardSkill format.
 * Throws on any unrecognized effect/condition type so future unseen skills fail loudly.
 */
export function convertOfficialSkill(
  skillRows: readonly OfficialSkillRow[],
  activateRows: readonly OfficialSkillActivateEffectRow[],
  onceRows: readonly OfficialSkillOnceEffectRow[],
  skillId: number,
  targetLevel = 5,
  skillName?: string,
): CardSkill {
  const levelMatch = <T extends { skillId: number; skillLevel?: number }>(row: T) =>
    row.skillId === skillId && (row.skillLevel ?? 0) === targetLevel;

  const skill = skillRows.find(levelMatch);
  if (!skill) {
    throw new Error(`官方技能 #${skillId} 缺少等级 ${targetLevel} 定义。`);
  }
  const durationSec = skill.duration ?? 0;
  if (!Number.isFinite(durationSec) || durationSec < 0) {
    throw new Error(`官方技能 #${skillId} 持续时间无效：${String(skill.duration)}`);
  }

  const acts = activateRows
    .filter(levelMatch)
    .slice()
    .sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
  const onces = onceRows.filter(levelMatch);

  const onceEffects: OnceEffect[] = onces.map((row) => {
    if (row.onceEffectType !== "life" || row.onceEffectValueType !== "real_value") {
      throw new Error(`官方技能 #${skillId} 瞬时效果类型不支持：${String(row.onceEffectType)}/${String(row.onceEffectValueType)}`);
    }
    const lifeCond = row.onceEffectConditionLifeType;
    let condition: OnceEffect["condition"];
    if (lifeCond === "under_life") {
      condition = { kind: "life_below", life: row.onceEffectConditionLife ?? 0 };
    } else if (lifeCond === "over_life") {
      condition = { kind: "life_at_least", life: row.onceEffectConditionLife ?? 0 };
    } else if (lifeCond !== undefined && lifeCond !== "") {
      throw new Error(`官方技能 #${skillId} 瞬时生命条件不支持：${lifeCond}`);
    }
    return {
      kind: "life_delta",
      value: row.onceEffectValue ?? 0,
      ...(condition ? { condition } : {}),
    };
  });

  // In official tables (#37-#46), `score_continued_note_judge` and its fallback `score` row both carry the same
  // unificationActivateEffectValue. Attach unificationBonus only to the `until_great_or_below` effect.
  const hasContinuedJudge = acts.some((row) => row.activateEffectType === "score_continued_note_judge");

  const timedEffects: TimedEffect[] = [];
  let pendingStack: { addPct: number; maxBoostPct: number; fallbackBase: number } | undefined;

  for (const row of acts) {
    const effectType = row.activateEffectType ?? "";
    const valueType = row.activateEffectValueType ?? "";
    const cond = row.activateCondition ?? "";
    const boostPct = row.activateEffectValue ?? 0;

    switch (effectType) {
      case "score": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score 值类型不支持：${valueType}`);
        const condition = cond === "perfect"
          ? ({ kind: "perfect_only" } as const)
          : cond === "good" || cond === ""
            ? ({ kind: "always" } as const)
            : (() => { throw new Error(`官方技能 #${skillId} score 条件不支持：${cond}`); })();
        const unificationBonus = hasContinuedJudge ? undefined : parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition,
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_continued_note_judge": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_continued_note_judge 值类型不支持：${valueType}`);
        const unificationBonus = parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition: { kind: "until_great_or_below" },
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_only_perfect": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_only_perfect 值类型不支持：${valueType}`);
        const unificationBonus = parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition: { kind: "perfect_only" },
          greatOrBelow: "zero",
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_under_great_half": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_under_great_half 值类型不支持：${valueType}`);
        const unificationBonus = parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition: { kind: "perfect_only" },
          greatOrBelow: "half",
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_over_life": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_over_life 值类型不支持：${valueType}`);
        const unificationBonus = parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition: { kind: "life_at_least", life: row.activateConditionLife ?? 0 },
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_under_life": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_under_life 值类型不支持：${valueType}`);
        const unificationBonus = parseUnificationBonus(row, skillId);
        timedEffects.push({
          kind: "score_up",
          boostPct,
          condition: { kind: "life_below", life: row.activateConditionLife ?? 0 },
          ...(unificationBonus ? { unificationBonus } : {}),
        });
        break;
      }
      case "score_rate_up_with_perfect": {
        if (valueType !== "rate") throw new Error(`官方技能 #${skillId} score_rate_up_with_perfect 值类型不支持：${valueType}`);
        const addPct = row.activateEffectStackValue ?? 0;
        const maxBoostPct = row.activateEffectMaxValue ?? 0;
        if (addPct <= 0 || maxBoostPct <= 0) {
          throw new Error(`官方技能 #${skillId} perfectStack 参数无效：add=${addPct}, max=${maxBoostPct}`);
        }
        pendingStack = { addPct, maxBoostPct, fallbackBase: boostPct };
        break;
      }
      case "judge": {
        if (cond !== "great" && cond !== "good" && cond !== "bad") {
          throw new Error(`官方技能 #${skillId} judge 条件不支持：${cond}`);
        }
        timedEffects.push({ kind: "judgment_upgrade", minJudgment: cond });
        break;
      }
      case "damage": {
        timedEffects.push({ kind: "damage_shield" });
        break;
      }
      case "never_die": {
        timedEffects.push({ kind: "never_die" });
        break;
      }
      default:
        throw new Error(`官方技能 #${skillId} 持续效果类型不支持：${effectType}`);
    }
  }

  if (pendingStack) {
    // Merge into the base `score_up` effect (official #61 stores base 100% in seq 1 and stack +0.5%->150% in seq 2).
    const baseIdx = timedEffects.findIndex(
      (effect) => effect.kind === "score_up" && effect.condition.kind === "always" && effect.perfectStack === undefined,
    );
    if (baseIdx >= 0) {
      const base = timedEffects[baseIdx] as Extract<TimedEffect, { kind: "score_up" }>;
      timedEffects[baseIdx] = {
        ...base,
        perfectStack: { addPct: pendingStack.addPct, maxBoostPct: pendingStack.maxBoostPct },
      };
    } else {
      timedEffects.push({
        kind: "score_up",
        boostPct: pendingStack.fallbackBase,
        condition: { kind: "always" },
        perfectStack: { addPct: pendingStack.addPct, maxBoostPct: pendingStack.maxBoostPct },
      });
    }
  }

  const durationText = formatDuration(durationSec, acts[0]?.colorDescription);
  const rawDescription = skill.description?.trim() || skill.simpleDescription?.trim() || "";
  const description = formatDescription(rawDescription, durationText, onces[0]);

  return {
    name: skillName ?? "",
    description,
    durationSec,
    ...(onceEffects.length > 0 ? { onceEffects } : {}),
    timedEffects,
  };
}
