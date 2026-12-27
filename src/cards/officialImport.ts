import { inspectPng } from "../resources/normalizeImagePng";
import { observeResourceIntegrity } from "../resources/sha256";
import { formatCardDisplayName, normalizeCardSearchText, resolveCharacterName } from "./cardDisplayMeta";
import {
  CARD_FORMAT,
  CARD_SCHEMA_VERSION,
  canonicalCardFileName,
  type CardVariant,
  type CardVariantVisuals,
  type CustomCardManifest,
  type MediaRef,
} from "./manifest";
import { getCardSkillCategories, type OfficialCardFilterState, type OfficialCardSortBy } from "./cardDisplayMeta";
import type { OfficialCardCatalogEntry, OfficialCardVariantImages } from "./officialCatalog";

export type OfficialImportOutcome =
  | { readonly kind: "success"; readonly message: string }
  | { readonly kind: "warning"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

const VARIANT_LABEL: Readonly<Record<CardVariant, string>> = {
  normal: "特训前",
  after_training: "特训后",
};

function isCompleteVariant(images: OfficialCardVariantImages | undefined): boolean {
  return Boolean(images?.fullArt && images?.squareThumb);
}

/**
 * Classifies Bestdori card image download results into three-tier outcome messages.
 */
export function classifyOfficialImportOutcome(
  cardName: string,
  expectedVariants: readonly CardVariant[],
  downloadedByVariant: Readonly<Partial<Record<CardVariant, OfficialCardVariantImages>>>,
  corruptDownload = false,
): OfficialImportOutcome {
  const usable = expectedVariants.filter((variant) => isCompleteVariant(downloadedByVariant[variant]));
  if (usable.length === 0) {
    return {
      kind: "error",
      message: corruptDownload
        ? "从 Bestdori 下载的图片资源无效或已损坏，无法导入。\n请检查网络后重试。"
        : "无法从 Bestdori 获取该卡牌的有效卡面资源，导入失败。\n请检查网络后重试，或选择其他卡牌。",
    };
  }
  if (usable.length < expectedVariants.length) {
    const label = VARIANT_LABEL[usable[0]!];
    return {
      kind: "warning",
      message: `仅获取到「${label}」的卡面资源，已导入卡牌「${cardName}」。\n缺少的形态可在编辑页自行补充。`,
    };
  }
  const missingTrim = usable.filter((variant) => !downloadedByVariant[variant]?.standingTrim);
  if (missingTrim.length === usable.length) {
    return {
      kind: "warning",
      message: `已导入卡牌「${cardName}」，但 Bestdori 缺少该卡的透明立绘。\n当前无法设为展示图片，可在编辑页自行补充。`,
    };
  }
  if (missingTrim.length > 0) {
    return {
      kind: "warning",
      message: `已导入卡牌「${cardName}」，但「${VARIANT_LABEL[missingTrim[0]!]}」缺少透明立绘。\n该形态无法设为展示图片，可在编辑页自行补充。`,
    };
  }
  return { kind: "success", message: `已导入卡牌「${cardName}」` };
}

async function makeStrictPngRef(
  bytes: Uint8Array,
  fileName: string,
  requireAvatarSize: boolean,
): Promise<MediaRef> {
  const profile = inspectPng(bytes);
  if (profile === null || profile.bitDepth !== 8 || profile.colorType !== 6 || profile.interlace !== 0) {
    throw new Error(`从 Bestdori 下载的图片格式无效（${fileName}）。`);
  }
  if (requireAvatarSize && (profile.width !== 180 || profile.height !== 180)) {
    throw new Error(`从 Bestdori 下载的头像尺寸无效（${profile.width}×${profile.height}）。`);
  }
  const observed = await observeResourceIntegrity(bytes);
  if (observed.status === "rejected") throw new Error(observed.failure.boundary);
  return {
    sha256: observed.value.sha256,
    byteLength: observed.value.byteLength,
    mimeType: "image/png",
    fileName,
  };
}

export async function buildManifestFromOfficialEntry(
  entry: OfficialCardCatalogEntry,
  downloadedByVariant: Readonly<Partial<Record<CardVariant, OfficialCardVariantImages>>>,
  options: {
    readonly includeFullLimitBreak?: boolean;
    readonly cardIdOverride?: string;
  } = {},
): Promise<{
  readonly manifest: CustomCardManifest;
  readonly media: Record<string, Uint8Array>;
  readonly outcome: OfficialImportOutcome;
}> {
  const cardName = formatCardDisplayName({
    title: entry.title,
    character: { kind: "official", characterId: entry.characterId },
  }, { [entry.characterId]: entry.characterName });

  const outcome = classifyOfficialImportOutcome(cardName, entry.expectedVariants, downloadedByVariant);
  if (outcome.kind === "error") {
    throw new Error(outcome.message);
  }

  const media: Record<string, Uint8Array> = {};
  const variants: { normal?: CardVariantVisuals; after_training?: CardVariantVisuals } = {};

  for (const variant of entry.expectedVariants) {
    const imgs = downloadedByVariant[variant];
    if (!imgs?.fullArt || !imgs.squareThumb) continue;
    const fullRef = await makeStrictPngRef(imgs.fullArt, canonicalCardFileName(`variants.${variant}.fullArt`, "image/png"), false);
    media[fullRef.sha256] = imgs.fullArt;
    const thumbRef = await makeStrictPngRef(imgs.squareThumb, canonicalCardFileName(`variants.${variant}.squareThumb`, "image/png"), true);
    media[thumbRef.sha256] = imgs.squareThumb;
    let standingTrim: MediaRef | undefined;
    if (imgs.standingTrim) {
      standingTrim = await makeStrictPngRef(imgs.standingTrim, canonicalCardFileName(`variants.${variant}.standingTrim`, "image/png"), false);
      media[standingTrim.sha256] = imgs.standingTrim;
    }
    const cutInPlacement = entry.cutInPlacementByVariant[variant];
    variants[variant] = {
      fullArt: fullRef,
      ...(standingTrim ? { standingTrim } : {}),
      squareThumb: thumbRef,
      ...(cutInPlacement ? { placement: { ...cutInPlacement } } : {}),
    };
  }

  const activeVariant: CardVariant = variants.after_training ? "after_training" : "normal";
  const manifest: CustomCardManifest = {
    format: CARD_FORMAT,
    schemaVersion: CARD_SCHEMA_VERSION,
    cardId: options.cardIdOverride ?? entry.cardId,
    title: entry.title,
    character: { kind: "official", characterId: entry.characterId },
    band: { kind: "official", bandId: entry.bandId },
    rarity: entry.rarity,
    attribute: entry.attribute,
    activeVariant,
    variants,
    stats: options.includeFullLimitBreak ? { ...entry.statsWithFullLimitBreak } : { ...entry.statsWithoutLimitBreak },
    ...(entry.skill ? { skill: structuredClone(entry.skill) } : {}),
    ...(entry.sdResourceName ? { stageChibi: { kind: "official", assetCode: entry.sdResourceName } } : {}),
  };

  return { manifest, media, outcome };
}

function earliestReleaseAt(entry: OfficialCardCatalogEntry): number {
  let min = Number.POSITIVE_INFINITY;
  for (const val of Object.values(entry.releasedAtByServer)) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0 && val < min) {
      min = val;
    }
  }
  return Number.isFinite(min) ? min : entry.situationId;
}

export function sortOfficialCardEntries(
  entries: readonly OfficialCardCatalogEntry[],
  sortKey: OfficialCardSortBy,
  sortOrder: "asc" | "desc",
  includeFullLimitBreak = false,
): OfficialCardCatalogEntry[] {
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    const sa = includeFullLimitBreak ? a.statsWithFullLimitBreak : a.statsWithoutLimitBreak;
    const sb = includeFullLimitBreak ? b.statsWithFullLimitBreak : b.statsWithoutLimitBreak;
    let diff = 0;
    switch (sortKey) {
      case "releaseOrder":
        diff = earliestReleaseAt(a) - earliestReleaseAt(b);
        break;
      case "situationId":
        diff = a.situationId - b.situationId;
        break;
      case "rarity":
        diff = a.rarity - b.rarity;
        break;
      case "total":
        diff = (sa.performance + sa.technique + sa.visual) - (sb.performance + sb.technique + sb.visual);
        break;
      case "performance":
        diff = sa.performance - sb.performance;
        break;
      case "technique":
        diff = sa.technique - sb.technique;
        break;
      case "visual":
        diff = sa.visual - sb.visual;
        break;
    }
    if (diff !== 0) return diff * dir;
    return (a.situationId - b.situationId) * dir;
  });
}

export function filterAndSortOfficialCards(
  entries: readonly OfficialCardCatalogEntry[],
  filter: OfficialCardFilterState,
  includeFullLimitBreak = false,
): OfficialCardCatalogEntry[] {
  const kw = filter.keyword.trim().toLowerCase();
  const idMatch = /^#?(\d+)$/.exec(kw);
  const targetId = idMatch ? Number(idMatch[1]) : null;
  const searchTerm = idMatch ? idMatch[1]! : normalizeCardSearchText(kw);

  const matched = entries.filter((entry) => {
    if (filter.rarities.length > 0 && !filter.rarities.includes(entry.rarity)) return false;
    if (filter.attributes.length > 0 && !filter.attributes.includes(entry.attribute)) return false;
    if (filter.characters.length > 0 && !filter.characters.includes(`official:${entry.characterId}`)) return false;
    if (filter.skills.length > 0) {
      const cats = getCardSkillCategories(entry.skill);
      if (!filter.skills.some((selected) => cats.includes(selected))) return false;
    }
    if (searchTerm) {
      const displayCharacterName = resolveCharacterName({ kind: "official", characterId: entry.characterId }, { [entry.characterId]: entry.characterName });
      const hay = normalizeCardSearchText(`${entry.situationId} ${entry.title} ${displayCharacterName} ${entry.characterName} ${entry.bandName} ${entry.skill?.name ?? ""} ${entry.skill?.description ?? ""}`);
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  const sorted = sortOfficialCardEntries(matched, filter.sortBy, filter.sortDirection, includeFullLimitBreak);
  if (targetId === null) return sorted;
  const exact = sorted.filter((entry) => entry.situationId === targetId);
  if (exact.length === 0) return sorted;
  const rest = sorted.filter((entry) => entry.situationId !== targetId);
  return [...exact, ...rest];
}
