import { appLog } from "../logging/applicationLogger";
import { fetchBestdoriFileBlob } from "../services/bestdori/api";
import { inBackgroundNetwork } from "../services/bestdori/transport";
import { inspectPng, normalizeSourcePng } from "../resources/normalizeImagePng";
import type { OfficialMaster } from "../services/officialMusicMaster";
import { OFFICIAL_SERVER_ORDER, type OfficialServer } from "../services/officialMusicSources";
import {
  CARD_ATTRIBUTES,
  officialCardId,
  type CardAttribute,
  type CardPlacement,
  type CardRarity,
  type CardSkill,
  type CardStats,
  type CardVariant,
} from "./manifest";
import { convertOfficialSkill } from "./officialSkill";
import { computeOfficialCardStats, type OfficialLimitBreakRow } from "./officialStats";

/** Field-by-field text localization fallback order. */
export const CARD_TEXT_SERVER_ORDER: readonly OfficialServer[] = ["cn", "jp", "tw", "en"];

export const OFFICIAL_SERVER_LABELS: Readonly<Record<OfficialServer, string>> = Object.freeze({
  jp: "日服",
  cn: "大陆服",
  tw: "台服",
  en: "英服",
});

/** Image & structural metadata priority order: JP first. */
export const CARD_ASSET_SERVER_ORDER: readonly OfficialServer[] = OFFICIAL_SERVER_ORDER; // ["jp", "cn", "tw", "en"]

export const CARD_AVATAR_SIZE = Object.freeze({ width: 180, height: 180 });
const BESTDORI_ASSETS_BASE = "https://bestdori.com/assets";

export interface OfficialCardCatalogEntry {
  readonly situationId: number;
  readonly cardId: string;
  readonly characterId: number;
  readonly characterName: string;
  readonly bandId: number;
  readonly bandName: string;
  readonly title: string;
  readonly rarity: CardRarity;
  readonly attribute: CardAttribute;
  readonly resourceSetName: string;
  readonly sdResourceName?: string;
  readonly situationType?: string;
  readonly hasTraining: boolean;
  readonly expectedVariants: readonly CardVariant[];
  readonly availableServers: readonly OfficialServer[];
  readonly releasedAtByServer: Readonly<Partial<Record<OfficialServer, number>>>;
  readonly statsWithoutLimitBreak: CardStats;
  readonly statsWithFullLimitBreak: CardStats;
  readonly skillId?: number;
  readonly skill?: CardSkill;
  readonly cutInPlacementByVariant: Readonly<Partial<Record<CardVariant, Pick<CardPlacement, "cutInX" | "cutInY" | "cutInScale">>>>;
}

export interface OfficialCardCatalogBuildResult {
  readonly entries: readonly OfficialCardCatalogEntry[];
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function expectedOfficialCardVariants(situation: {
  readonly situationType?: string;
  readonly training?: unknown;
}): readonly CardVariant[] {
  const type = situation.situationType?.trim().toLowerCase();
  // CharacterSituationModel.get_IsOnlyAfterTrainingSituation (card-face-and-thumbnail-10-2-4/README.md):
  // birthday and animation cards only exist in `after_training` even when `training` is present in master.
  if (type === "birthday" || type === "animation") return ["after_training"];
  return situation.training ? ["normal", "after_training"] : ["normal"];
}

function isReleasedAt(releasedAt: number | undefined, nowMs: number): boolean {
  return typeof releasedAt === "number" && Number.isFinite(releasedAt) && releasedAt > 0 && releasedAt <= nowMs;
}

/**
 * Merges JP/CN/TW/EN decoded official masters into one unified card catalog:
 * - filters out unreleased/future entries (`releasedAt <= 0 || releasedAt > nowMs`)
 * - text fields fall back individually in `CN -> JP -> TW -> EN` order
 * - structural fields, cut-in coordinates, and image servers prefer `JP` first
 */
export function buildOfficialCardCatalog(
  mastersByServer: Readonly<Partial<Record<OfficialServer, OfficialMaster>>>,
  nowMs = Date.now(),
): OfficialCardCatalogBuildResult {
  const releasedBySit = new Map<number, OfficialServer[]>();
  const releasedAtBySit = new Map<number, Partial<Record<OfficialServer, number>>>();

  for (const server of CARD_ASSET_SERVER_ORDER) {
    const master = mastersByServer[server];
    const sits = master?.masterCharacterSituationMap?.entries;
    if (!sits) continue;
    for (const sit of Object.values(sits)) {
      if (!isReleasedAt(sit.releasedAt, nowMs)) continue;
      const servers = releasedBySit.get(sit.situationId) ?? [];
      servers.push(server);
      releasedBySit.set(sit.situationId, servers);
      const dates = releasedAtBySit.get(sit.situationId) ?? {};
      dates[server] = sit.releasedAt!;
      releasedAtBySit.set(sit.situationId, dates);
    }
  }

  const limitBreakByServer = new Map<OfficialServer, OfficialLimitBreakRow[]>();
  for (const server of CARD_ASSET_SERVER_ORDER) {
    const lbEntries = mastersByServer[server]?.masterLimitBreakMap?.entries;
    if (lbEntries) limitBreakByServer.set(server, Object.values(lbEntries));
  }

  const entries: OfficialCardCatalogEntry[] = [];

  const sortedSituationIds = Array.from(releasedBySit.keys()).sort((a, b) => a - b);
  for (const situationId of sortedSituationIds) {
    const key = String(situationId);
    const availableServers = releasedBySit.get(situationId)!;
    const releasedAtByServer = releasedAtBySit.get(situationId)!;

    // Primary structural source: JP first among servers that have released this card.
    const primaryServer = availableServers[0]!;
    const primaryMaster = mastersByServer[primaryServer]!;
    const primarySit = primaryMaster.masterCharacterSituationMap!.entries![key]!;

    const rarity = primarySit.rarity;
    if (!Number.isInteger(rarity) || rarity < 1 || rarity > 5) continue;
    const attrRaw = primarySit.attribute?.trim().toLowerCase();
    if (!attrRaw || !(CARD_ATTRIBUTES as readonly string[]).includes(attrRaw)) continue;
    const resourceSetName = nonEmpty(primarySit.resourceSetName);
    if (!resourceSetName) continue;

    // Text fallback: field-by-field CN -> JP -> TW -> EN (only from servers that have released this card or contain the lookup row).
    const firstText = (pick: (server: OfficialServer, master: OfficialMaster) => string | undefined): string => {
      for (const server of CARD_TEXT_SERVER_ORDER) {
        const master = mastersByServer[server];
        if (!master) continue;
        const found = nonEmpty(pick(server, master));
        if (found) return found;
      }
      return "";
    };

    const characterId = primarySit.characterId;
    const lookupOrder = [...availableServers, ...CARD_ASSET_SERVER_ORDER.filter((s) => !availableServers.includes(s))];
    const bandId = (() => {
      for (const server of lookupOrder) {
        const found = mastersByServer[server]?.masterCharacterInfoMap?.entries?.[String(characterId)]?.bandId;
        if (typeof found === "number" && found > 0) return found;
      }
      return 0;
    })();
    if (bandId <= 0) continue;

    const title = firstText((server, master) => {
      if (!availableServers.includes(server)) return undefined;
      return master.masterCharacterSituationMap?.entries?.[key]?.prefix;
    });
    const characterName = firstText((_, master) =>
      master.masterCharacterInfoMap?.entries?.[String(characterId)]?.characterName,
    );
    const bandName = firstText((_, master) =>
      master.masterBandMap?.entries?.[String(bandId)]?.bandName,
    );

    const sdResourceName = (() => {
      for (const server of availableServers) {
        const found = nonEmpty(mastersByServer[server]?.masterCharacterSituationMap?.entries?.[key]?.sdResourceName);
        if (found) return found;
      }
      return undefined;
    })();

    const lbRows = limitBreakByServer.get(primaryServer);
    const statsWithoutLimitBreak = computeOfficialCardStats(primarySit, {
      includeFullLimitBreak: false,
      limitBreakRows: lbRows,
    });
    const statsWithFullLimitBreak = computeOfficialCardStats(primarySit, {
      includeFullLimitBreak: true,
      limitBreakRows: lbRows,
    });

    // Resolve situationSkillId -> { skillId, skillName } with CN -> JP -> TW -> EN text fallback.
    const situationSkillId = primarySit.situationSkillId;
    const resolvedSkillId = (() => {
      if (situationSkillId === undefined || situationSkillId <= 0) return undefined;
      for (const server of lookupOrder) {
        const sid = mastersByServer[server]?.masterSituationSkillMap?.entries?.[String(situationSkillId)]?.skillId;
        if (typeof sid === "number" && sid > 0) return sid;
      }
      return undefined;
    })();
    const skillName = firstText((_, master) =>
      situationSkillId ? master.masterSituationSkillMap?.entries?.[String(situationSkillId)]?.skillName : undefined,
    );

    let skill: CardSkill | undefined;
    if (resolvedSkillId !== undefined) {
      let lastError: string | undefined;
      for (const server of CARD_TEXT_SERVER_ORDER) {
        const master = mastersByServer[server];
        if (!master?.masterSkillList?.entries) continue;
        try {
          skill = convertOfficialSkill(
            master.masterSkillList.entries,
            master.masterSkillActivateEffectList?.entries ?? [],
            master.masterSkillOnceEffectList?.entries ?? [],
            resolvedSkillId,
            5,
            skillName,
          );
          lastError = undefined;
          break;
        } catch (error) {
          lastError = `${server} skill #${resolvedSkillId}: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (!skill && lastError) {
        appLog("warn", "official.card-skill-convert-failed", { situationId, skillId: resolvedSkillId, error: lastError });
      }
    }

    // Cut-in coordinates: prefer JP -> CN -> TW -> EN.
    const cutInPlacementByVariant: Partial<Record<CardVariant, Pick<CardPlacement, "cutInX" | "cutInY" | "cutInScale">>> = {};
    for (const server of CARD_ASSET_SERVER_ORDER) {
      const rows = mastersByServer[server]?.masterCutInSituationPositionListMap?.entries?.[key]?.entries;
      if (!rows || rows.length === 0) continue;
      for (const row of rows) {
        const status = row.situationStatus;
        if (status !== "normal" && status !== "after_training") continue;
        if (cutInPlacementByVariant[status]) continue;
        cutInPlacementByVariant[status] = {
          ...(typeof row.positionX === "number" && Number.isFinite(row.positionX) ? { cutInX: row.positionX } : {}),
          ...(typeof row.positionY === "number" && Number.isFinite(row.positionY) ? { cutInY: row.positionY } : {}),
          ...(typeof row.scale === "number" && Number.isFinite(row.scale) && row.scale > 0 ? { cutInScale: row.scale } : {}),
        };
      }
    }

    entries.push({
      situationId,
      cardId: officialCardId(situationId),
      characterId,
      characterName,
      bandId,
      bandName,
      title,
      rarity: rarity as CardRarity,
      attribute: attrRaw as CardAttribute,
      resourceSetName,
      ...(sdResourceName ? { sdResourceName } : {}),
      ...(primarySit.situationType ? { situationType: primarySit.situationType } : {}),
      hasTraining: Boolean(primarySit.training),
      expectedVariants: expectedOfficialCardVariants(primarySit),
      availableServers,
      releasedAtByServer,
      statsWithoutLimitBreak,
      statsWithFullLimitBreak,
      ...(resolvedSkillId !== undefined ? { skillId: resolvedSkillId } : {}),
      ...(skill ? { skill } : {}),
      cutInPlacementByVariant,
    });
  }

  return { entries };
}

export function officialCardThumbBucket(situationId: number): string {
  return `card${String(Math.floor(situationId / 50)).padStart(5, "0")}_rip`;
}

export interface OfficialCardAssetUrls {
  readonly fullArt: readonly string[];
  readonly standingTrim: readonly string[];
  readonly squareThumb: readonly string[];
}

/** Candidate Bestdori asset URLs ordered by released servers with JP priority. */
export function officialCardAssetUrls(
  card: Pick<OfficialCardCatalogEntry, "situationId" | "resourceSetName" | "availableServers">,
  variant: CardVariant,
): OfficialCardAssetUrls {
  const ordered = CARD_ASSET_SERVER_ORDER.filter((server) => card.availableServers.includes(server));
  const bucket = officialCardThumbBucket(card.situationId);
  const fullArt = ordered.map(
    (server) => `${BESTDORI_ASSETS_BASE}/${server}/characters/resourceset/${card.resourceSetName}_rip/card_${variant}.png`,
  );
  const standingTrim = ordered.map(
    (server) => `${BESTDORI_ASSETS_BASE}/${server}/characters/resourceset/${card.resourceSetName}_rip/trim_${variant}.png`,
  );
  const squareThumb = ordered.map(
    (server) => `${BESTDORI_ASSETS_BASE}/${server}/thumb/chara/${bucket}/${card.resourceSetName}_${variant}.png`,
  );
  return { fullArt, standingTrim, squareThumb };
}

export function hasPngSignature(bytes: Uint8Array): boolean {
  return inspectPng(bytes) !== null;
}

export type BestdoriBlobFetcher = (url: string, mimeType: string, label?: string) => Promise<Blob>;

export interface DownloadOfficialCardImageOptions {
  readonly label: string;
  readonly fixedSize?: Readonly<{ width: number; height: number }> | null;
  readonly signal?: AbortSignal;
  readonly fetchBlobImpl?: BestdoriBlobFetcher;
  readonly normalizeImpl?: typeof normalizeSourcePng;
}

/**
 * Downloads a card image via the Rust-backed `fetchBestdoriFileBlob` transport inside `inBackgroundNetwork`
 * (bypasses WebView CORS and prevents DownloadOverlay from blocking the cancel button), skipping HTTP 200 HTML bodies.
 */
export async function downloadOfficialCardImage(
  candidateUrls: readonly string[],
  options: DownloadOfficialCardImageOptions,
): Promise<{ readonly url: string; readonly bytes: Uint8Array } | null> {
  const fetchBlob = options.fetchBlobImpl ?? ((url, mime, label) => inBackgroundNetwork(() => fetchBestdoriFileBlob(url, mime, label)));
  const normalizeFn = options.normalizeImpl ?? normalizeSourcePng;
  const fixedSize = options.fixedSize ?? null;

  for (const url of candidateUrls) {
    if (options.signal?.aborted) {
      throw new DOMException("已取消导入", "AbortError");
    }
    let blob: Blob;
    try {
      blob = await fetchBlob(url, "image/png", options.label);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      continue;
    }
    if (options.signal?.aborted) {
      throw new DOMException("已取消导入", "AbortError");
    }
    const raw = new Uint8Array(await blob.arrayBuffer());
    // Bestdori returns HTTP 200 text/html for missing assets; reject anything without a valid PNG header.
    if (!hasPngSignature(raw)) continue;
    const normalized = await normalizeFn(raw, options.label, fixedSize);
    return { url, bytes: normalized };
  }
  return null;
}

export interface OfficialCardVariantImages {
  readonly fullArt: Uint8Array | null;
  readonly standingTrim: Uint8Array | null;
  readonly squareThumb: Uint8Array | null;
}

export async function fetchOfficialCardVariantImages(
  card: Pick<OfficialCardCatalogEntry, "situationId" | "resourceSetName" | "availableServers">,
  variant: CardVariant,
  options: {
    readonly signal?: AbortSignal;
    readonly fetchBlobImpl?: BestdoriBlobFetcher;
    readonly normalizeImpl?: typeof normalizeSourcePng;
    readonly onSlotDone?: () => void;
    readonly onCorrupt?: () => void;
  } = {},
): Promise<OfficialCardVariantImages> {
  const urls = officialCardAssetUrls(card, variant);
  const runSlot = async (list: readonly string[], label: string, fixedSize: { width: number; height: number } | null) => {
    try {
      const res = await downloadOfficialCardImage(list, {
        label,
        fixedSize,
        signal: options.signal,
        fetchBlobImpl: options.fetchBlobImpl,
        normalizeImpl: options.normalizeImpl,
      });
      return res?.bytes ?? null;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      options.onCorrupt?.();
      return null;
    } finally {
      options.onSlotDone?.();
    }
  };
  const [fullArt, standingTrim, squareThumb] = await Promise.all([
    runSlot(urls.fullArt, `official ${card.situationId} ${variant} fullArt`, null),
    runSlot(urls.standingTrim, `official ${card.situationId} ${variant} standingTrim`, null),
    runSlot(urls.squareThumb, `official ${card.situationId} ${variant} squareThumb`, CARD_AVATAR_SIZE),
  ]);
  return { fullArt, standingTrim, squareThumb };
}
