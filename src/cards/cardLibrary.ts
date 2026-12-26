import type { CardSelectionPreferences } from "../app/editorSettingsSnapshot";
import { appLog } from "../logging/applicationLogger";
import { ORIGINAL_PORTRAIT_HEIGHT } from "../components/originalPortraitLayout";
import { renderToRgbaPng } from "../resources/normalizeImagePng";
import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import {
  ResourceFailureError,
  type ResourceRef,
  type UserResourceDescriptor,
} from "../resources/contracts";
import {
  CARD_DISPLAY_PORTRAIT_REF,
  CARD_LIGHT_BACKGROUND_REF,
  customCardResourceRef,
} from "../resources/displayImage";
import {
  canonicalCardJson,
  collectCardMediaEntries,
  isCardUuid,
  normalizeManifestForExport,
  validateCustomCardManifest,
  type CardPlacement,
  type CardVariant,
  type CustomCardManifest,
} from "./manifest";
import { cardMediaArchivePath } from "./gccardArchive";
import { CustomCardError } from "./errors";

export interface StoredCustomCard {
  readonly ref: ResourceRef;
  readonly cardId: string;
  readonly manifest: CustomCardManifest;
  /** Local library metadata only (never stored in card.json or .gccard). */
  readonly addedAt: number;
  readonly updatedAt: number;
}

export interface BrokenCustomCard {
  readonly ref: ResourceRef;
  readonly cardId: string;
  readonly reason: string;
}

export interface CustomCardListResult {
  readonly cards: StoredCustomCard[];
  readonly broken: BrokenCustomCard[];
}

export interface SaveCustomCardResult {
  readonly card: StoredCustomCard;
  readonly prefs: CardSelectionPreferences;
}

export interface DeleteCustomCardResult {
  readonly prefs: CardSelectionPreferences;
}

function readDescriptorTimestamps(descriptor: UserResourceDescriptor | null): { addedAt: number; updatedAt: number } {
  const addedAt = typeof descriptor?.addedAt === "number" && Number.isFinite(descriptor.addedAt) ? descriptor.addedAt : 0;
  const updatedAt = typeof descriptor?.updatedAt === "number" && Number.isFinite(descriptor.updatedAt) ? descriptor.updatedAt : addedAt;
  return { addedAt, updatedAt };
}

function requireCardUuid(cardId: string): void {
  if (!isCardUuid(cardId)) throw new Error(`无效的卡牌 ID：${cardId}`);
}

function parseStoredCustomCardManifest(
  ref: ResourceRef,
  cardId: string,
  manifestJson: string,
  descriptor: UserResourceDescriptor | null,
): StoredCustomCard {
  const parsed = JSON.parse(manifestJson) as unknown;
  const manifest = validateCustomCardManifest(parsed);
  if (manifest.cardId !== cardId) {
    throw new Error(`本地卡牌记录 ID 不一致：期望 ${cardId}，实际 ${manifest.cardId}`);
  }
  const { addedAt, updatedAt } = readDescriptorTimestamps(descriptor);
  return { ref, cardId, manifest, addedAt, updatedAt };
}

export async function readCustomCard(
  manager: ApplicationResourceManager,
  cardId: string,
): Promise<StoredCustomCard | null> {
  requireCardUuid(cardId);
  const ref = customCardResourceRef(cardId);
  if (!manager.hasInstalledRecord(ref)) return null;
  const snapshot = await manager.createSnapshotFromRefs({ card: ref });
  if (snapshot.status === "rejected") throw new ResourceFailureError(snapshot.failure);
  const lease = await manager.acquireSnapshot(snapshot.value.snapshotId);
  if (lease.status === "rejected") throw new ResourceFailureError(lease.failure);
  try {
    const raw = await lease.value.readBytes("card", "card.json");
    const manifestJson = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    const descriptor = manager.getInstalledDescriptor(ref) as UserResourceDescriptor | null;
    return parseStoredCustomCardManifest(ref, cardId, manifestJson, descriptor);
  } finally {
    await lease.value.release();
  }
}

export async function listCustomCards(
  manager: ApplicationResourceManager,
): Promise<CustomCardListResult> {
  const listed = await manager.readCustomCardManifests();
  if (listed.status === "rejected") throw new ResourceFailureError(listed.failure);
  const cards: StoredCustomCard[] = [];
  const broken: BrokenCustomCard[] = [];
  const prefix = "user/cards/";
  for (const entry of listed.value) {
    const descriptor = entry.descriptor;
    if (descriptor.origin !== "user" || descriptor.purpose !== "custom-card") continue;
    if (!descriptor.ref.id.startsWith(prefix)) continue;
    const cardId = descriptor.ref.id.slice(prefix.length);
    if (entry.manifestJson === null) {
      appLog("warn", "cards.library.broken-card", { cardId, reason: entry.readError ?? "missing card.json" });
      broken.push({ ref: descriptor.ref, cardId, reason: "文件已损坏，无法读取" });
      continue;
    }
    try {
      requireCardUuid(cardId);
      cards.push(parseStoredCustomCardManifest(descriptor.ref, cardId, entry.manifestJson, descriptor));
    } catch (cause) {
      appLog("warn", "cards.library.broken-card", {
        cardId,
        code: cause instanceof CustomCardError ? cause.code : "invalid",
        reason: cause instanceof Error ? cause.message : String(cause),
      });
      const reason = cause instanceof CustomCardError && cause.code === "unsupported_version"
        ? "格式版本高于当前程序"
        : "文件已损坏，无法读取";
      broken.push({ ref: descriptor.ref, cardId, reason });
    }
  }
  return { cards, broken };
}

async function readCardMediaBytes(
  manager: ApplicationResourceManager,
  cardId: string,
  sha256: string,
): Promise<Uint8Array> {
  const ref = customCardResourceRef(cardId);
  const snapshot = await manager.createSnapshotFromRefs({ card: ref });
  if (snapshot.status === "rejected") throw new ResourceFailureError(snapshot.failure);
  const lease = await manager.acquireSnapshot(snapshot.value.snapshotId);
  if (lease.status === "rejected") throw new ResourceFailureError(lease.failure);
  try {
    return await lease.value.readBytes("card", cardMediaArchivePath(sha256));
  } finally {
    await lease.value.release();
  }
}

export function isDefaultPortraitPlacement(placement: CardPlacement | undefined): boolean {
  return (placement?.portraitOffsetX ?? 0) === 0
    && (placement?.portraitOffsetY ?? 0) === 0
    && (placement?.portraitScale ?? 1) === 1;
}

/**
 * Computes canvas size (height fixed at ORIGINAL_PORTRAIT_HEIGHT = 1024) and draw rect for
 * baking portraitOffsetX/Y/Scale into `user/application/card-display-portrait`.
 */
export function computeBakedPortraitDrawRect(
  sourceWidth: number,
  sourceHeight: number,
  placement: CardPlacement | undefined,
): {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly drawX: number;
  readonly drawY: number;
  readonly drawWidth: number;
  readonly drawHeight: number;
} {
  const canvasHeight = ORIGINAL_PORTRAIT_HEIGHT;
  const baseWidth = sourceHeight > 0 ? sourceWidth * (canvasHeight / sourceHeight) : canvasHeight;
  const scale = placement?.portraitScale ?? 1;
  const offsetX = placement?.portraitOffsetX ?? 0;
  const offsetY = placement?.portraitOffsetY ?? 0;
  const drawWidth = baseWidth * scale;
  const drawHeight = canvasHeight * scale;
  // Lock height at 1024 and compute drawX relative to the original baseWidth;
  // expand rightward only so Home/Result's fixed left=-788, height=1024 never clips or re-centers.
  const drawX = (baseWidth - drawWidth) / 2 + offsetX;
  const drawY = (canvasHeight - drawHeight) / 2 + offsetY;
  const canvasWidth = Math.max(1, Math.ceil(Math.max(baseWidth, drawX + drawWidth)));
  return {
    canvasWidth,
    canvasHeight,
    drawX,
    drawY,
    drawWidth,
    drawHeight,
  };
}

export async function bakePortraitPlacement(
  sourceBytes: Uint8Array,
  placement: CardPlacement | undefined,
): Promise<Uint8Array> {
  if (isDefaultPortraitPlacement(placement)) return sourceBytes;
  if (typeof createImageBitmap !== "function") {
    throw new Error("烘焙展示立绘偏移与缩放需要浏览器画布环境（createImageBitmap）。");
  }
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(sourceBytes)], { type: "image/png" }), {
    imageOrientation: "none",
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const rect = computeBakedPortraitDrawRect(bitmap.width, bitmap.height, placement);
    return await renderToRgbaPng(
      rect.canvasWidth,
      rect.canvasHeight,
      "baked card display portrait",
      (context) => context.drawImage(bitmap, rect.drawX, rect.drawY, rect.drawWidth, rect.drawHeight),
    );
  } finally {
    bitmap.close();
  }
}

async function syncDerivedDisplayPortrait(
  manager: ApplicationResourceManager,
  manifest: CustomCardManifest,
): Promise<boolean> {
  const visuals = manifest.variants[manifest.activeVariant];
  const standingTrim = visuals?.standingTrim;
  if (!standingTrim) {
    if (manager.hasInstalledRecord(CARD_DISPLAY_PORTRAIT_REF)) {
      const removed = await manager.remove(CARD_DISPLAY_PORTRAIT_REF);
      if (removed.status === "rejected") throw new ResourceFailureError(removed.failure);
    }
    return false;
  }
  const rawBytes = await readCardMediaBytes(manager, manifest.cardId, standingTrim.sha256);
  const derivedBytes = await bakePortraitPlacement(rawBytes, visuals?.placement);
  const installed = await manager.installUserImage("card-display-portrait", derivedBytes);
  if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
  return true;
}

async function syncDerivedLightBackground(
  manager: ApplicationResourceManager,
  manifest: CustomCardManifest,
): Promise<void> {
  const fullArt = manifest.variants[manifest.activeVariant]?.fullArt;
  if (!fullArt) throw new Error("卡牌当前形态缺少整张卡面，无法同步轻量模式背景。");
  const bytes = await readCardMediaBytes(manager, manifest.cardId, fullArt.sha256);
  const installed = await manager.installUserImage("card-light-background", bytes);
  if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
}

/**
 * Atomically saves or updates a custom card in `user/cards/<cardId>`.
 * `mediaBytesByHash` may omit unchanged blobs when updating an existing card.
 * Automatically re-syncs derived display images if this card is currently selected.
 */
export async function saveCustomCard(
  manager: ApplicationResourceManager,
  inputManifest: CustomCardManifest,
  mediaBytesByHash: Readonly<Record<string, Uint8Array>> = {},
  prefs: CardSelectionPreferences = {},
  options: { readonly nowMs?: number } = {},
): Promise<SaveCustomCardResult> {
  const manifest = validateCustomCardManifest(inputManifest);
  const manifestJson = canonicalCardJson(manifest);
  const entries = collectCardMediaEntries(manifest);
  const seen = new Set<string>();
  const media = [];
  for (const entry of entries) {
    if (seen.has(entry.ref.sha256)) continue;
    seen.add(entry.ref.sha256);
    const bytes = mediaBytesByHash[entry.ref.sha256];
    media.push({
      sha256: entry.ref.sha256,
      byteLength: entry.ref.byteLength,
      mediaType: entry.ref.mimeType,
      ...(bytes !== undefined ? { bytes } : {}),
    });
  }
  const installed = await manager.installCustomCard({
    cardId: manifest.cardId,
    title: manifest.title,
    manifestJson,
    media,
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
  });
  if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
  const descriptor = installed.value as UserResourceDescriptor;
  const { addedAt, updatedAt } = readDescriptorTimestamps(descriptor);
  const card: StoredCustomCard = { ref: installed.value.ref, cardId: manifest.cardId, manifest, addedAt, updatedAt };

  let nextPrefs: CardSelectionPreferences = { ...prefs };
  if (prefs.displayCardId === manifest.cardId) {
    const ok = await syncDerivedDisplayPortrait(manager, manifest);
    if (!ok) {
      const { displayCardId: _removed, ...rest } = nextPrefs;
      nextPrefs = rest;
    }
  }
  if (prefs.lightBackgroundCardId === manifest.cardId) {
    await syncDerivedLightBackground(manager, manifest);
  }
  return { card, prefs: nextPrefs };
}

export async function setCardActiveVariant(
  manager: ApplicationResourceManager,
  cardId: string,
  variant: CardVariant,
  prefs: CardSelectionPreferences = {},
  options: { readonly nowMs?: number } = {},
): Promise<SaveCustomCardResult> {
  const current = await readCustomCard(manager, cardId);
  if (!current) throw new Error(`找不到本地卡牌：${cardId}`);
  if (!current.manifest.variants[variant]) {
    throw new Error(`该卡牌没有「${variant}」形态图像。`);
  }
  const updated: CustomCardManifest = { ...current.manifest, activeVariant: variant };
  return saveCustomCard(manager, updated, {}, prefs, options);
}

export async function selectDisplayCard(
  manager: ApplicationResourceManager,
  cardId: string | null,
  prefs: CardSelectionPreferences = {},
): Promise<CardSelectionPreferences> {
  if (cardId === null) {
    if (manager.hasInstalledRecord(CARD_DISPLAY_PORTRAIT_REF)) {
      const removed = await manager.remove(CARD_DISPLAY_PORTRAIT_REF);
      if (removed.status === "rejected") throw new ResourceFailureError(removed.failure);
    }
    const { displayCardId: _removed, ...rest } = prefs;
    return rest;
  }
  const card = await readCustomCard(manager, cardId);
  if (!card) throw new Error(`找不到本地卡牌：${cardId}`);
  if (!card.manifest.variants[card.manifest.activeVariant]?.standingTrim) {
    throw new Error("该卡牌没有透明立绘，无法设为首页与结算的展示立绘。");
  }
  await syncDerivedDisplayPortrait(manager, card.manifest);
  return { ...prefs, displayCardId: cardId };
}

export async function selectLightBackgroundCard(
  manager: ApplicationResourceManager,
  cardId: string | null,
  prefs: CardSelectionPreferences = {},
): Promise<CardSelectionPreferences> {
  if (cardId === null) {
    if (manager.hasInstalledRecord(CARD_LIGHT_BACKGROUND_REF)) {
      const removed = await manager.remove(CARD_LIGHT_BACKGROUND_REF);
      if (removed.status === "rejected") throw new ResourceFailureError(removed.failure);
    }
    const { lightBackgroundCardId: _removed, ...rest } = prefs;
    return rest;
  }
  const card = await readCustomCard(manager, cardId);
  if (!card) throw new Error(`找不到本地卡牌：${cardId}`);
  await syncDerivedLightBackground(manager, card.manifest);
  return { ...prefs, lightBackgroundCardId: cardId };
}

export function resolveDisplayImageRef(
  manager: ApplicationResourceManager,
  prefs: CardSelectionPreferences,
): ResourceRef {
  if (prefs.displayCardId && manager.hasInstalledRecord(CARD_DISPLAY_PORTRAIT_REF)) {
    return CARD_DISPLAY_PORTRAIT_REF;
  }
  return manager.getDisplayImageRef();
}

export function resolveLightBackgroundRef(
  manager: ApplicationResourceManager,
  prefs: CardSelectionPreferences,
): ResourceRef | null {
  if (prefs.lightBackgroundCardId && manager.hasInstalledRecord(CARD_LIGHT_BACKGROUND_REF)) {
    return CARD_LIGHT_BACKGROUND_REF;
  }
  return null;
}

export async function deleteCustomCard(
  manager: ApplicationResourceManager,
  cardId: string,
  prefs: CardSelectionPreferences = {},
): Promise<DeleteCustomCardResult> {
  requireCardUuid(cardId);
  const removed = await manager.remove(customCardResourceRef(cardId));
  if (removed.status === "rejected") throw new ResourceFailureError(removed.failure);

  let nextPrefs: CardSelectionPreferences = { ...prefs };
  if (prefs.displayCardId === cardId) {
    if (manager.hasInstalledRecord(CARD_DISPLAY_PORTRAIT_REF)) {
      const res = await manager.remove(CARD_DISPLAY_PORTRAIT_REF);
      if (res.status === "rejected") throw new ResourceFailureError(res.failure);
    }
    const { displayCardId: _removed, ...rest } = nextPrefs;
    nextPrefs = rest;
  }
  if (prefs.lightBackgroundCardId === cardId) {
    if (manager.hasInstalledRecord(CARD_LIGHT_BACKGROUND_REF)) {
      const res = await manager.remove(CARD_LIGHT_BACKGROUND_REF);
      if (res.status === "rejected") throw new ResourceFailureError(res.failure);
    }
    const { lightBackgroundCardId: _removed, ...rest } = nextPrefs;
    nextPrefs = rest;
  }
  return { prefs: nextPrefs };
}

/** Exports a stored card natively via Rust streaming StoredZipWriter (media bytes never enter webview memory). */
export async function exportCustomCardArchiveNatively(
  manifest: CustomCardManifest,
  fileName: string,
  invoke: (command: string, args: Record<string, unknown>) => Promise<string | null>,
): Promise<string | null> {
  const normalized = normalizeManifestForExport(manifest);
  return invoke("export_custom_card", {
    cardId: normalized.cardId,
    fileName,
    manifestJson: canonicalCardJson(normalized),
  });
}
