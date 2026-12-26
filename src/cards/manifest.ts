import { CustomCardError } from "./errors";
export const CARD_FORMAT = "GarupaEditor.CustomCard" as const;
export const CARD_SCHEMA_VERSION = 1 as const;

export const CARD_ATTRIBUTES = ["happy", "cool", "powerful", "pure"] as const;
export type CardAttribute = (typeof CARD_ATTRIBUTES)[number];
export type CardRarity = 1 | 2 | 3 | 4 | 5;
export const CARD_VARIANTS = ["normal", "after_training"] as const;
export type CardVariant = (typeof CARD_VARIANTS)[number];

export interface MediaRef {
  readonly sha256: string; // 64-char UPPERCASE hex (aligns with src/resources/sha256.ts)
  readonly byteLength: number;
  readonly mimeType: string;
  readonly fileName: string;
}

export interface CardPlacement {
  readonly portraitOffsetX?: number;
  readonly portraitOffsetY?: number;
  readonly portraitScale?: number;
  readonly cutInX?: number;
  readonly cutInY?: number;
  readonly cutInScale?: number;
}

export interface CardVariantVisuals {
  readonly fullArt: MediaRef;
  readonly standingTrim?: MediaRef;
  readonly squareThumb: MediaRef;
  readonly placement?: CardPlacement;
}

export type ScoreCondition =
  | { readonly kind: "always" }
  | { readonly kind: "perfect_only" }
  | { readonly kind: "until_great_or_below" }
  | { readonly kind: "life_at_least" | "life_below"; readonly life: number };

export type UnificationBonus = { readonly boostPct: number } & (
  | { readonly condition: "same_band"; readonly bandId: number }
  | { readonly condition: "same_attribute"; readonly attribute: CardAttribute }
);

export type OnceEffect = {
  readonly kind: "life_delta";
  readonly value: number;
  readonly condition?:
    | { readonly kind: "always" }
    | { readonly kind: "life_at_least" | "life_below"; readonly life: number };
};

export type TimedEffect =
  | {
      readonly kind: "score_up";
      readonly boostPct: number;
      readonly condition: ScoreCondition;
      readonly greatOrBelow?: "half" | "zero";
      readonly perfectStack?: { readonly addPct: number; readonly maxBoostPct: number };
      readonly unificationBonus?: UnificationBonus;
    }
  | { readonly kind: "judgment_upgrade"; readonly minJudgment: "great" | "good" | "bad" }
  | { readonly kind: "damage_shield" }
  | { readonly kind: "never_die" };

export interface CardSkill {
  readonly name: string;
  readonly description: string;
  readonly durationSec: number;
  readonly onceEffects?: readonly OnceEffect[];
  readonly timedEffects: readonly TimedEffect[];
}

export interface CardStats {
  readonly performance: number;
  readonly technique: number;
  readonly visual: number;
}

export type CardCharacter =
  | { readonly kind: "official"; readonly characterId: number }
  | { readonly kind: "custom"; readonly name: string; readonly fallbackChibiCharacterId?: number };

export type CardBand =
  | { readonly kind: "official"; readonly bandId: number }
  | { readonly kind: "custom"; readonly name: string; readonly emblem?: MediaRef };

export type StageChibi = { readonly kind: "official"; readonly assetCode: string };

export interface CardCutIn {
  readonly text?: string;
  readonly voice?: MediaRef;
}

export interface CustomCardManifest {
  readonly format: typeof CARD_FORMAT;
  readonly schemaVersion: typeof CARD_SCHEMA_VERSION;
  readonly cardId: string; // lowercase standard UUID
  readonly title: string;
  readonly character: CardCharacter;
  readonly band: CardBand;
  readonly rarity: CardRarity;
  readonly attribute: CardAttribute;
  readonly activeVariant: CardVariant;
  readonly variants: {
    readonly normal?: CardVariantVisuals;
    readonly after_training?: CardVariantVisuals;
  };
  readonly stats: CardStats;
  readonly skill?: CardSkill;
  readonly stageChibi?: StageChibi;
  readonly cutIn?: CardCutIn;
}

export type CardMediaSlot =
  | "variants.normal.fullArt"
  | "variants.normal.standingTrim"
  | "variants.normal.squareThumb"
  | "variants.after_training.fullArt"
  | "variants.after_training.standingTrim"
  | "variants.after_training.squareThumb"
  | "band.emblem"
  | "cutIn.voice";

export interface CardMediaEntry {
  readonly slot: CardMediaSlot;
  readonly ref: MediaRef;
  readonly exportFileName: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_UPPER_PATTERN = /^[0-9A-F]{64}$/;
const MIME_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
const OFFICIAL_CARD_UUID_PREFIX = "00000000-0000-4000-8000-";

const IMAGE_MIME_TYPES = new Set(["image/png"]);
const AUDIO_MIME_TYPES = new Set(["audio/ogg", "audio/mpeg", "audio/wav", "audio/mp4"]);

const AUDIO_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/mp4": "m4a",
};

const IMAGE_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
};

export function officialCardId(situationId: number): string {
  if (!Number.isSafeInteger(situationId) || situationId < 0 || situationId > 0xffffffffffff) {
    throw new Error(`Invalid official situationId: ${situationId}`);
  }
  return `${OFFICIAL_CARD_UUID_PREFIX}${situationId.toString(16).padStart(12, "0")}`;
}

export function isOfficialCardId(cardId: string): boolean {
  return UUID_PATTERN.test(cardId) && cardId.startsWith(OFFICIAL_CARD_UUID_PREFIX);
}

export function generateCardId(): string {
  if (typeof crypto !== "object" || crypto === null || typeof crypto.randomUUID !== "function") {
    throw new Error("crypto.randomUUID is required to generate custom card IDs.");
  }
  return crypto.randomUUID().toLowerCase();
}

export function isCardUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isUppercaseSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_UPPER_PATTERN.test(value);
}

export function canonicalCardFileName(slot: CardMediaSlot, mimeType: string): string {
  const mime = mimeType.toLowerCase();
  const imgExt = IMAGE_EXT_BY_MIME[mime] ?? "png";
  switch (slot) {
    case "variants.normal.fullArt": return `full-art-normal.${imgExt}`;
    case "variants.normal.standingTrim": return `standing-trim-normal.${imgExt}`;
    case "variants.normal.squareThumb": return `square-thumb-normal.${imgExt}`;
    case "variants.after_training.fullArt": return `full-art-after-training.${imgExt}`;
    case "variants.after_training.standingTrim": return `standing-trim-after-training.${imgExt}`;
    case "variants.after_training.squareThumb": return `square-thumb-after-training.${imgExt}`;
    case "band.emblem": return `band-emblem.${imgExt}`;
    case "cutIn.voice": return `cut-in-voice.${AUDIO_EXT_BY_MIME[mime] ?? "bin"}`;
  }
}

export function canonicalCardJson(value: unknown): string {
  const encode = (item: unknown): unknown => {
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new Error("自定义卡牌数据包含无效数值。");
    }
    if (Array.isArray(item)) return item.map(encode);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>)
          .filter(([, entryValue]) => entryValue !== undefined)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, entryValue]) => [key, encode(entryValue)]),
      );
    }
    return item;
  };
  return JSON.stringify(encode(value));
}

export function collectCardMediaEntries(manifest: CustomCardManifest): CardMediaEntry[] {
  const entries: CardMediaEntry[] = [];
  const push = (slot: CardMediaSlot, ref: MediaRef | undefined) => {
    if (!ref) return;
    entries.push({ slot, ref, exportFileName: canonicalCardFileName(slot, ref.mimeType) });
  };
  for (const variant of CARD_VARIANTS) {
    const visuals = manifest.variants[variant];
    if (!visuals) continue;
    push(`variants.${variant}.fullArt`, visuals.fullArt);
    push(`variants.${variant}.standingTrim`, visuals.standingTrim);
    push(`variants.${variant}.squareThumb`, visuals.squareThumb);
  }
  if (manifest.band.kind === "custom") push("band.emblem", manifest.band.emblem);
  push("cutIn.voice", manifest.cutIn?.voice);
  return entries;
}

/** Rewrites every MediaRef.fileName to its fixed canonical export name so local filenames never leak. */
export function normalizeManifestForExport(input: CustomCardManifest): CustomCardManifest {
  const manifest = validateCustomCardManifest(input);
  const rename = (slot: CardMediaSlot, ref: MediaRef): MediaRef => ({
    sha256: ref.sha256,
    byteLength: ref.byteLength,
    mimeType: ref.mimeType,
    fileName: canonicalCardFileName(slot, ref.mimeType),
  });
  const normalizeVariant = (variant: CardVariant, visuals: CardVariantVisuals): CardVariantVisuals => ({
    fullArt: rename(`variants.${variant}.fullArt`, visuals.fullArt),
    ...(visuals.standingTrim ? { standingTrim: rename(`variants.${variant}.standingTrim`, visuals.standingTrim) } : {}),
    squareThumb: rename(`variants.${variant}.squareThumb`, visuals.squareThumb),
    ...(visuals.placement ? { placement: { ...visuals.placement } } : {}),
  });
  const variants: { normal?: CardVariantVisuals; after_training?: CardVariantVisuals } = {};
  if (manifest.variants.normal) variants.normal = normalizeVariant("normal", manifest.variants.normal);
  if (manifest.variants.after_training) variants.after_training = normalizeVariant("after_training", manifest.variants.after_training);

  const band: CardBand = manifest.band.kind === "custom"
    ? {
        kind: "custom",
        name: manifest.band.name,
        ...(manifest.band.emblem ? { emblem: rename("band.emblem", manifest.band.emblem) } : {}),
      }
    : { ...manifest.band };

  const stageChibi: StageChibi | undefined = manifest.stageChibi === undefined
    ? undefined
    : { ...manifest.stageChibi };

  const cutIn: CardCutIn | undefined = manifest.cutIn === undefined
    ? undefined
    : {
        ...(manifest.cutIn.text !== undefined ? { text: manifest.cutIn.text } : {}),
        ...(manifest.cutIn.voice ? { voice: rename("cutIn.voice", manifest.cutIn.voice) } : {}),
      };

  return {
    format: CARD_FORMAT,
    schemaVersion: CARD_SCHEMA_VERSION,
    cardId: manifest.cardId,
    title: manifest.title,
    character: { ...manifest.character },
    band,
    rarity: manifest.rarity,
    attribute: manifest.attribute,
    activeVariant: manifest.activeVariant,
    variants,
    stats: { ...manifest.stats },
    ...(manifest.skill !== undefined ? { skill: structuredClone(manifest.skill) } : {}),
    ...(stageChibi ? { stageChibi } : {}),
    ...(cutIn ? { cutIn } : {}),
  };
}

export function validateCustomCardManifest(input: unknown): CustomCardManifest {
  const root = expectRecord(input, "卡牌清单", [
    "format", "schemaVersion", "cardId", "title", "character", "band", "rarity", "attribute",
    "activeVariant", "variants", "stats", "skill", "stageChibi", "cutIn",
  ]);
  if (root.format !== CARD_FORMAT) {
    throw new CustomCardError("invalid_format", `不支持的卡牌格式：${String(root.format)}`);
  }
  if (root.schemaVersion !== CARD_SCHEMA_VERSION) {
    throw new CustomCardError(
      typeof root.schemaVersion === "number" && Number.isFinite(root.schemaVersion) && root.schemaVersion > CARD_SCHEMA_VERSION
        ? "unsupported_version"
        : "corrupt_data",
      `不支持的卡牌清单版本：${String(root.schemaVersion)}`,
    );
  }
  if (!isCardUuid(root.cardId)) {
    throw new Error("卡牌 ID 必须是小写标准 UUID。");
  }
  const title = expectString(root.title, "卡牌称号", true);
  const character = validateCharacter(root.character);
  const band = validateBand(root.band);
  const rarity = root.rarity;
  if (typeof rarity !== "number" || !Number.isInteger(rarity) || rarity < 1 || rarity > 5) {
    throw new Error("卡牌稀有度必须是 1 到 5 的整数。");
  }
  const attribute = expectEnum(root.attribute, CARD_ATTRIBUTES, "卡牌属性");
  const activeVariant = expectEnum(root.activeVariant, CARD_VARIANTS, "当前特训形态");

  const rawVariants = expectRecord(root.variants, "卡牌图像形态", ["normal", "after_training"]);
  const normal = rawVariants.normal === undefined ? undefined : validateVariantVisuals(rawVariants.normal, "normal");
  const afterTraining = rawVariants.after_training === undefined
    ? undefined
    : validateVariantVisuals(rawVariants.after_training, "after_training");
  if (!normal && !afterTraining) {
    throw new Error("卡牌至少需要包含特训前或特训后其中一套图像。");
  }
  if ((activeVariant === "normal" && !normal) || (activeVariant === "after_training" && !afterTraining)) {
    throw new Error(`当前选中的特训形态（${activeVariant}）缺少对应图像槽位。`);
  }

  const stats = validateStats(root.stats);
  const skill = root.skill === undefined ? undefined : validateSkill(root.skill);
  const stageChibi = root.stageChibi === undefined ? undefined : validateStageChibi(root.stageChibi);
  const cutIn = root.cutIn === undefined ? undefined : validateCutIn(root.cutIn);

  return {
    format: CARD_FORMAT,
    schemaVersion: CARD_SCHEMA_VERSION,
    cardId: root.cardId,
    title,
    character,
    band,
    rarity: rarity as CardRarity,
    attribute,
    activeVariant,
    variants: {
      ...(normal ? { normal } : {}),
      ...(afterTraining ? { after_training: afterTraining } : {}),
    },
    stats,
    ...(skill !== undefined ? { skill } : {}),
    ...(stageChibi ? { stageChibi } : {}),
    ...(cutIn ? { cutIn } : {}),
  };
}

function expectRecord(value: unknown, label: string, allowedKeys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}必须是对象。`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new Error(`${label}包含未定义的字段：${key}`);
  }
  return record;
}

function expectString(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== "string") throw new Error(`${label}必须是字符串。`);
  if (!allowEmpty && value.trim().length === 0) throw new Error(`${label}不能为空。`);
  return value;
}

function expectPositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label}必须是正整数。`);
  }
  return value;
}

function expectNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label}必须是非负整数。`);
  }
  return value;
}

function expectFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label}必须是有限数值。`);
  }
  return value;
}

function expectEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${label}取值无效：${String(value)}`);
  }
  return value as T;
}

function validateSafeFileName(value: unknown, label: string): string {
  const name = expectString(value, label, false);
  if (
    name.length > 128 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new Error(`${label}文件名不安全：${name}`);
  }
  return name;
}

function validateMediaRef(value: unknown, label: string, allowedMimes: ReadonlySet<string>): MediaRef {
  const record = expectRecord(value, label, ["sha256", "byteLength", "mimeType", "fileName"]);
  if (!isUppercaseSha256(record.sha256)) {
    throw new Error(`${label} SHA-256 必须是 64 位大写十六进制。`);
  }
  const byteLength = expectPositiveInt(record.byteLength, `${label}字节数`);
  const mimeType = expectString(record.mimeType, `${label}媒体类型`).toLowerCase();
  if (!MIME_PATTERN.test(mimeType) || !allowedMimes.has(mimeType)) {
    throw new Error(`${label}不支持的媒体类型：${mimeType}`);
  }
  const fileName = validateSafeFileName(record.fileName, label);
  return { sha256: record.sha256, byteLength, mimeType, fileName };
}

function validatePlacement(value: unknown, label: string): CardPlacement {
  const record = expectRecord(value, label, [
    "portraitOffsetX", "portraitOffsetY", "portraitScale",
    "cutInX", "cutInY", "cutInScale",
  ]);
  const out: {
    portraitOffsetX?: number; portraitOffsetY?: number; portraitScale?: number;
    cutInX?: number; cutInY?: number; cutInScale?: number;
  } = {};
  for (const key of ["portraitOffsetX", "portraitOffsetY", "cutInX", "cutInY"] as const) {
    if (record[key] !== undefined) out[key] = expectFiniteNumber(record[key], `${label}.${key}`);
  }
  for (const key of ["portraitScale", "cutInScale"] as const) {
    if (record[key] !== undefined) {
      const scale = expectFiniteNumber(record[key], `${label}.${key}`);
      if (scale <= 0) throw new Error(`${label}.${key}必须大于 0。`);
      out[key] = scale;
    }
  }
  return out;
}

function validateVariantVisuals(value: unknown, variant: CardVariant): CardVariantVisuals {
  const label = variant === "normal" ? "特训前图像" : "特训后图像";
  const record = expectRecord(value, label, ["fullArt", "standingTrim", "squareThumb", "placement"]);
  const fullArt = validateMediaRef(record.fullArt, `${label}.fullArt`, IMAGE_MIME_TYPES);
  const standingTrim = record.standingTrim === undefined
    ? undefined
    : validateMediaRef(record.standingTrim, `${label}.standingTrim`, IMAGE_MIME_TYPES);
  const squareThumb = validateMediaRef(record.squareThumb, `${label}.squareThumb`, IMAGE_MIME_TYPES);
  const placement = record.placement === undefined
    ? undefined
    : validatePlacement(record.placement, `${label}.placement`);
  return {
    fullArt,
    ...(standingTrim ? { standingTrim } : {}),
    squareThumb,
    ...(placement ? { placement } : {}),
  };
}

function validateCharacter(value: unknown): CardCharacter {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("角色信息必须是对象。");
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind === "official") {
    const record = expectRecord(value, "官方角色", ["kind", "characterId"]);
    return { kind: "official", characterId: expectPositiveInt(record.characterId, "官方角色 ID") };
  }
  if (kind === "custom") {
    const record = expectRecord(value, "自定义角色", ["kind", "name", "fallbackChibiCharacterId"]);
    return {
      kind: "custom",
      name: expectString(record.name, "自定义角色名"),
      ...(record.fallbackChibiCharacterId !== undefined
        ? { fallbackChibiCharacterId: expectPositiveInt(record.fallbackChibiCharacterId, "回退小人角色 ID") }
        : {}),
    };
  }
  throw new Error(`未知角色类型：${String(kind)}`);
}

function validateBand(value: unknown): CardBand {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("乐队信息必须是对象。");
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind === "official") {
    const record = expectRecord(value, "官方乐队", ["kind", "bandId"]);
    return { kind: "official", bandId: expectPositiveInt(record.bandId, "官方乐队 ID") };
  }
  if (kind === "custom") {
    const record = expectRecord(value, "自定义乐队", ["kind", "name", "emblem"]);
    return {
      kind: "custom",
      name: expectString(record.name, "自定义乐队名"),
      ...(record.emblem !== undefined
        ? { emblem: validateMediaRef(record.emblem, "乐队徽标", IMAGE_MIME_TYPES) }
        : {}),
    };
  }
  throw new Error(`未知乐队类型：${String(kind)}`);
}

function validateStats(value: unknown): CardStats {
  const record = expectRecord(value, "三维数值", ["performance", "technique", "visual"]);
  return {
    performance: expectNonNegativeInt(record.performance, "演出值"),
    technique: expectNonNegativeInt(record.technique, "技巧值"),
    visual: expectNonNegativeInt(record.visual, "形象值"),
  };
}

function validateLifeCondition(value: unknown, label: string): { kind: "always" } | { kind: "life_at_least" | "life_below"; life: number } {
  const record = expectRecord(value, label, ["kind", "life"]);
  if (record.kind === "always") {
    if (record.life !== undefined) throw new Error(`${label}为 always 时不应包含 life。`);
    return { kind: "always" };
  }
  if (record.kind === "life_at_least" || record.kind === "life_below") {
    return { kind: record.kind, life: expectNonNegativeInt(record.life, `${label}.life`) };
  }
  throw new Error(`${label}类型无效：${String(record.kind)}`);
}

function validateScoreCondition(value: unknown, label: string): ScoreCondition {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}必须是对象。`);
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind === "always" || kind === "perfect_only" || kind === "until_great_or_below") {
    expectRecord(value, label, ["kind"]);
    return { kind };
  }
  if (kind === "life_at_least" || kind === "life_below") {
    const record = expectRecord(value, label, ["kind", "life"]);
    return { kind, life: expectNonNegativeInt(record.life, `${label}.life`) };
  }
  throw new Error(`${label}类型无效：${String(kind)}`);
}

function validateUnificationBonus(value: unknown, label: string): UnificationBonus {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}必须是对象。`);
  }
  const condition = (value as Record<string, unknown>).condition;
  if (condition === "same_band") {
    const record = expectRecord(value, label, ["condition", "bandId", "boostPct"]);
    return {
      condition: "same_band",
      bandId: expectPositiveInt(record.bandId, `${label}.bandId`),
      boostPct: expectFiniteNumber(record.boostPct, `${label}.boostPct`),
    };
  }
  if (condition === "same_attribute") {
    const record = expectRecord(value, label, ["condition", "attribute", "boostPct"]);
    return {
      condition: "same_attribute",
      attribute: expectEnum(record.attribute, CARD_ATTRIBUTES, `${label}.attribute`),
      boostPct: expectFiniteNumber(record.boostPct, `${label}.boostPct`),
    };
  }
  throw new Error(`${label}条件无效：${String(condition)}`);
}

function validateSkill(value: unknown): CardSkill {
  const record = expectRecord(value, "技能", ["name", "description", "durationSec", "onceEffects", "timedEffects"]);
  const name = expectString(record.name, "技能名", true);
  const description = expectString(record.description, "技能描述", true);
  const durationSec = expectFiniteNumber(record.durationSec, "技能持续时间");
  if (durationSec < 0) throw new Error("技能持续时间不能为负数。");

  let onceEffects: OnceEffect[] | undefined;
  if (record.onceEffects !== undefined) {
    if (!Array.isArray(record.onceEffects)) throw new Error("技能瞬时效果必须是数组。");
    onceEffects = record.onceEffects.map((item, idx) => {
      const entry = expectRecord(item, `瞬时效果[${idx}]`, ["kind", "value", "condition"]);
      if (entry.kind !== "life_delta") throw new Error(`瞬时效果[${idx}]类型无效：${String(entry.kind)}`);
      const val = expectFiniteNumber(entry.value, `瞬时效果[${idx}].value`);
      if (!Number.isSafeInteger(val)) throw new Error(`瞬时效果[${idx}].value 必须是整数。`);
      return {
        kind: "life_delta",
        value: val,
        ...(entry.condition !== undefined
          ? { condition: validateLifeCondition(entry.condition, `瞬时效果[${idx}].condition`) }
          : {}),
      };
    });
  }

  if (!Array.isArray(record.timedEffects)) throw new Error("技能持续效果必须是数组。");
  const timedEffects: TimedEffect[] = record.timedEffects.map((item, idx) => {
    const label = `持续效果[${idx}]`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${label}必须是对象。`);
    }
    const kind = (item as Record<string, unknown>).kind;
    if (kind === "score_up") {
      const entry = expectRecord(item, label, [
        "kind", "boostPct", "condition", "greatOrBelow", "perfectStack", "unificationBonus",
      ]);
      const boostPct = expectFiniteNumber(entry.boostPct, `${label}.boostPct`);
      const condition = validateScoreCondition(entry.condition, `${label}.condition`);
      const greatOrBelow = entry.greatOrBelow === undefined
        ? undefined
        : expectEnum(entry.greatOrBelow, ["half", "zero"] as const, `${label}.greatOrBelow`);
      let perfectStack: { addPct: number; maxBoostPct: number } | undefined;
      if (entry.perfectStack !== undefined) {
        const stack = expectRecord(entry.perfectStack, `${label}.perfectStack`, ["addPct", "maxBoostPct"]);
        const addPct = expectFiniteNumber(stack.addPct, `${label}.perfectStack.addPct`);
        const maxBoostPct = expectFiniteNumber(stack.maxBoostPct, `${label}.perfectStack.maxBoostPct`);
        if (addPct <= 0 || maxBoostPct < boostPct) {
          throw new Error(`${label}.perfectStack 数值无效。`);
        }
        perfectStack = { addPct, maxBoostPct };
      }
      const unificationBonus = entry.unificationBonus === undefined
        ? undefined
        : validateUnificationBonus(entry.unificationBonus, `${label}.unificationBonus`);
      return {
        kind: "score_up",
        boostPct,
        condition,
        ...(greatOrBelow ? { greatOrBelow } : {}),
        ...(perfectStack ? { perfectStack } : {}),
        ...(unificationBonus ? { unificationBonus } : {}),
      };
    }
    if (kind === "judgment_upgrade") {
      const entry = expectRecord(item, label, ["kind", "minJudgment"]);
      return {
        kind: "judgment_upgrade",
        minJudgment: expectEnum(entry.minJudgment, ["great", "good", "bad"] as const, `${label}.minJudgment`),
      };
    }
    if (kind === "damage_shield") {
      expectRecord(item, label, ["kind"]);
      return { kind: "damage_shield" };
    }
    if (kind === "never_die") {
      expectRecord(item, label, ["kind"]);
      return { kind: "never_die" };
    }
    throw new Error(`${label}类型无效：${String(kind)}`);
  });

  if ((onceEffects?.length ?? 0) === 0 && timedEffects.length === 0) {
    throw new Error("技能至少需要包含一项瞬时效果或持续效果。");
  }

  return {
    name,
    description,
    durationSec,
    ...(onceEffects && onceEffects.length > 0 ? { onceEffects } : {}),
    timedEffects,
  };
}

function validateStageChibi(value: unknown): StageChibi {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("舞台小人信息必须是对象。");
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind === "official") {
    const record = expectRecord(value, "官方舞台小人", ["kind", "assetCode"]);
    return { kind: "official", assetCode: expectString(record.assetCode, "官方小人资源代号") };
  }
  throw new Error(`当前版本仅支持官方服装代号小人，不支持：${String(kind)}`);
}

function validateCutIn(value: unknown): CardCutIn {
  const record = expectRecord(value, "技能切入", ["text", "voice"]);
  return {
    ...(record.text !== undefined ? { text: expectString(record.text, "切入台词", true) } : {}),
    ...(record.voice !== undefined ? { voice: validateMediaRef(record.voice, "切入语音", AUDIO_MIME_TYPES) } : {}),
  };
}
