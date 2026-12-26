import { CustomCardError, formatCustomCardError, type CustomCardErrorCode } from "./errors";
import { unzipSync, zipSync } from "fflate";
import { inspectPng } from "../resources/normalizeImagePng";
import { observeResourceIntegrity } from "../resources/sha256";
import {
  canonicalCardJson,
  collectCardMediaEntries,
  normalizeManifestForExport,
  validateCustomCardManifest,
  type CardMediaSlot,
  type CustomCardManifest,
  type MediaRef,
} from "./manifest";

export const GCCARD_EXTENSION = ".gccard";
const CARD_MANIFEST_ENTRY = "card.json";
const ARCHIVE_MTIME = new Date(2000, 0, 1);

const DEFAULT_ZIP_EXTRACT_LIMITS: Required<ZipExtractLimits> = {
  maxCardCount: 200,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
};

export interface ZipExtractLimits {
  readonly maxCardCount?: number;
  readonly maxEntryBytes?: number;
  readonly maxTotalBytes?: number;
}

export interface ReadGccardResult {
  readonly manifest: CustomCardManifest;
  readonly media: Readonly<Record<string, Uint8Array>>; // keyed by UPPERCASE sha256
}

export type ZipCardEntryResult =
  | {
      readonly entryPath: string;
      readonly ok: true;
      readonly manifest: CustomCardManifest;
      readonly media: Readonly<Record<string, Uint8Array>>;
    }
  | {
      readonly entryPath: string;
      readonly ok: false;
      readonly reason: "oversize" | "invalid";
      readonly errorCode: CustomCardErrorCode;
      readonly message: string;
    };


export function cardMediaArchivePath(sha256: string): string {
  return `media/${sha256}`;
}

export function validateArchiveEntryPath(name: string): void {
  if (
    name.length === 0 ||
    name.length > 256 ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.includes("//") ||
    /[^\x20-\x7e]/.test(name)
  ) {
    throw new Error(`归档条目路径无效：${name}`);
  }
  for (const part of name.split("/")) {
    if (part.length === 0 || part === "." || part === "..") {
      throw new Error(`归档条目路径存在越界片段：${name}`);
    }
  }
}

function validateOuterZipEntryPath(name: string): void {
  if (
    name.length === 0 ||
    name.length > 512 ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.includes("//") ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new Error(`压缩包条目路径无效：${name}`);
  }
  for (const part of name.split("/")) {
    if (part.length === 0 || part === "." || part === "..") {
      throw new Error(`压缩包条目路径存在越界片段：${name}`);
    }
  }
}

function isSquareThumbSlot(slot: CardMediaSlot): boolean {
  return slot === "variants.normal.squareThumb" || slot === "variants.after_training.squareThumb";
}

function hasValidMediaMagic(ref: MediaRef, bytes: Uint8Array): boolean {
  const mime = ref.mimeType.toLowerCase();
  if (mime === "image/png") {
    const profile = inspectPng(bytes);
    return profile !== null && profile.bitDepth === 8 && profile.colorType === 6 && profile.interlace === 0;
  }
  if (mime === "audio/ogg") {
    return bytes.length >= 4 && String.fromCharCode(...bytes.subarray(0, 4)) === "OggS";
  }
  if (mime === "audio/wav") {
    return bytes.length >= 12
      && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF"
      && String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE";
  }
  if (mime === "audio/mpeg") {
    return bytes.length >= 3 && (
      String.fromCharCode(...bytes.subarray(0, 3)) === "ID3" ||
      (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
    );
  }
  if (mime === "audio/mp4") {
    return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp";
  }
  return true;
}

async function verifyMediaBytes(ref: MediaRef, bytes: Uint8Array, requireAvatarSize = false): Promise<void> {
  if (bytes.byteLength !== ref.byteLength) {
    throw new Error(`卡牌媒体字节长度不匹配（${ref.fileName}）：期望 ${ref.byteLength}，实际 ${bytes.byteLength}`);
  }
  const integrity = await observeResourceIntegrity(bytes);
  if (integrity.status === "rejected") {
    throw new Error(`卡牌媒体校验失败（${ref.fileName}）：${integrity.failure.boundary}`);
  }
  if (integrity.value.sha256 !== ref.sha256) {
    throw new Error(`卡牌媒体 SHA-256 不匹配（${ref.fileName}）。`);
  }
  if (ref.mimeType.toLowerCase() === "image/png") {
    const profile = inspectPng(bytes);
    if (profile === null || profile.bitDepth !== 8 || profile.colorType !== 6 || profile.interlace !== 0) {
      throw new Error(`卡牌图像必须是 8-bit 非交错 RGBA PNG（${ref.fileName}）。`);
    }
    if (requireAvatarSize && (profile.width !== 180 || profile.height !== 180)) {
      throw new Error(`卡牌方形头像尺寸必须为 180×180（${ref.fileName}，实际 ${profile.width}×${profile.height}）。`);
    }
    return;
  }
  if (!hasValidMediaMagic(ref, bytes)) {
    throw new Error(`卡牌媒体文件头与声明类型不符（${ref.fileName}：${ref.mimeType}）。`);
  }
}

/**
 * Serializes a validated custom card into a deterministic stored `.gccard` archive.
 * Local filenames in MediaRef are replaced with fixed canonical export names.
 */
export async function writeGccardArchive(
  inputManifest: CustomCardManifest,
  mediaBytesByHash: Readonly<Record<string, Uint8Array>>,
): Promise<Uint8Array> {
  const manifest = normalizeManifestForExport(inputManifest);
  const files: Record<string, Uint8Array> = {
    [CARD_MANIFEST_ENTRY]: new TextEncoder().encode(canonicalCardJson(manifest)),
  };
  const entries = collectCardMediaEntries(manifest);
  const hashes = Array.from(new Set(entries.map((entry) => entry.ref.sha256))).sort();
  for (const hash of hashes) {
    const entry = entries.find((item) => item.ref.sha256 === hash)!;
    const data = mediaBytesByHash[hash];
    if (!(data instanceof Uint8Array)) {
      throw new Error(`导出 .gccard 缺少媒体数据：${hash}`);
    }
    const requiresAvatar = entries.some((item) => item.ref.sha256 === hash && isSquareThumbSlot(item.slot));
    await verifyMediaBytes(entry.ref, data, requiresAvatar);
    files[cardMediaArchivePath(hash)] = data;
  }
  return zipSync(files, { level: 0, mtime: ARCHIVE_MTIME });
}

/**
 * Strictly validates and reads one `.gccard` archive:
 * - rejects path traversal, duplicate/case-colliding entries, and undeclared entries
 * - requires exactly one `card.json` matching schemaVersion 1
 * - verifies declared byteLength, uppercase SHA-256, and file magic for every media entry
 */
export async function readGccardArchive(bytes: Uint8Array): Promise<ReadGccardResult> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new CustomCardError("invalid_format", "卡牌文件为空。");
  }
  const seenRaw = new Set<string>();
  const allEntries: string[] = [];
  let manifestData: Uint8Array | undefined;
  let manifestCount = 0;

  let firstPass: Record<string, Uint8Array>;
  try {
    firstPass = unzipSync(bytes, {
      filter: (file) => {
        validateArchiveEntryPath(file.name);
        const lower = file.name.toLowerCase();
        if (seenRaw.has(lower)) {
          throw new CustomCardError("corrupt_data", `卡牌归档包含重复条目：${file.name}`);
        }
        seenRaw.add(lower);
        allEntries.push(file.name);
        if (file.name === CARD_MANIFEST_ENTRY) {
          manifestCount += 1;
          return true;
        }
        return false;
      },
    });
  } catch (error) {
    if (error instanceof CustomCardError) throw error;
    throw new CustomCardError("corrupt_data", "无法读取该卡牌文件，文件可能已损坏或格式无效", { cause: error });
  }
  manifestData = firstPass[CARD_MANIFEST_ENTRY];
  if (manifestCount !== 1 || !manifestData) {
    throw new CustomCardError("invalid_format", "卡牌文件格式无效（缺少唯一的 card.json）。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestData));
  } catch {
    throw new CustomCardError("corrupt_data", "卡牌清单 JSON 解析失败。");
  }
  const manifest = validateCustomCardManifest(parsed);

  const wantedByPath = new Map<string, MediaRef>();
  const avatarPaths = new Set<string>();
  for (const entry of collectCardMediaEntries(manifest)) {
    const path = cardMediaArchivePath(entry.ref.sha256);
    if (!wantedByPath.has(path)) wantedByPath.set(path, entry.ref);
    if (isSquareThumbSlot(entry.slot)) avatarPaths.add(path);
  }

  for (const name of allEntries) {
    if (name === CARD_MANIFEST_ENTRY) continue;
    if (!wantedByPath.has(name)) {
      throw new CustomCardError("corrupt_data", `卡牌归档包含未在清单中声明的条目：${name}`);
    }
  }

  const mediaFiles = wantedByPath.size === 0
    ? {}
    : unzipSync(bytes, {
        filter: (file) => {
          const expected = wantedByPath.get(file.name);
          if (!expected) return false;
          if (file.originalSize !== expected.byteLength) {
            throw new CustomCardError("corrupt_data", `卡牌媒体大小与清单不符：${file.name}`);
          }
          return true;
        },
      });

  const media: Record<string, Uint8Array> = {};
  for (const [path, ref] of wantedByPath) {
    const data = mediaFiles[path];
    if (!data) {
      throw new CustomCardError("corrupt_data", `卡牌归档缺少声明的媒体文件：${path}`);
    }
    await verifyMediaBytes(ref, data, avatarPaths.has(path));
    media[ref.sha256] = data;
  }

  return { manifest, media };
}

/**
 * Safely extracts and validates all `.gccard` entries from a plain `.zip` archive with per-entry fault isolation:
 * - Rejects whole ZIP only for corrupt/empty zip, path traversal, exact duplicate full paths, >200 cards,
 *   >512 MB total decompressed size, or zero `.gccard` entries.
 * - Allows identical basenames in different subdirectories.
 * - Reports oversize (>64 MB) or invalid individual `.gccard` entries as `{ ok: false }` without blocking valid cards.
 */
export async function extractGccardsFromZip(
  zipBytes: Uint8Array,
  limits: ZipExtractLimits = {},
): Promise<ZipCardEntryResult[]> {
  if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength === 0) {
    throw new CustomCardError("zip_corrupt", "压缩包为空。");
  }
  const maxCardCount = limits.maxCardCount ?? DEFAULT_ZIP_EXTRACT_LIMITS.maxCardCount;
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_ZIP_EXTRACT_LIMITS.maxEntryBytes;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_ZIP_EXTRACT_LIMITS.maxTotalBytes;

  const allPaths = new Set<string>();
  const oversizePaths = new Set<string>();
  const candidatePaths: string[] = [];
  let totalBytes = 0;
  let cardCount = 0;

  const extracted = unzipSync(zipBytes, {
    filter: (file) => {
      const isDir = file.name.endsWith("/");
      const checkName = isDir ? file.name.slice(0, -1) : file.name;
      if (checkName.length > 0) validateOuterZipEntryPath(checkName);
      if (isDir) return false;
      const lower = file.name.toLowerCase();
      if (allPaths.has(lower)) {
        throw new CustomCardError("zip_corrupt", `压缩包包含重复条目：${file.name}`);
      }
      allPaths.add(lower);
      if (file.name.startsWith("__MACOSX/")) return false;
      if (!lower.endsWith(GCCARD_EXTENSION)) return false;

      cardCount += 1;
      if (cardCount > maxCardCount) {
        throw new CustomCardError("zip_too_many_cards", `压缩包内卡牌数量超过上限（最多 ${maxCardCount} 张）。`);
      }
      candidatePaths.push(file.name);
      if (file.originalSize > maxEntryBytes) {
        oversizePaths.add(file.name);
        return false;
      }
      totalBytes += file.originalSize;
      if (totalBytes > maxTotalBytes) {
        throw new CustomCardError("zip_total_too_large", "压缩包解压总大小超过上限。");
      }
      return true;
    },
  });

  if (candidatePaths.length === 0) {
    throw new CustomCardError("zip_empty", "压缩包中未找到任何 .gccard 卡牌文件。");
  }

  let actualTotalBytes = 0;
  const results: ZipCardEntryResult[] = [];
  for (const entryPath of candidatePaths.sort()) {
    const baseName = entryPath.split("/").pop() || entryPath;
    if (oversizePaths.has(entryPath)) {
      results.push({
        entryPath,
        ok: false,
        reason: "oversize",
        errorCode: "entry_oversize",
        message: formatCustomCardError(new CustomCardError("entry_oversize", "", { fileName: baseName, limitMb: Math.round(maxEntryBytes / (1024 * 1024)) })).message,
      });
      continue;
    }
    const data = extracted[entryPath];
    if (!data) {
      results.push({
        entryPath,
        ok: false,
        reason: "invalid",
        errorCode: "corrupt_data",
        message: formatCustomCardError(new CustomCardError("corrupt_data", "")).message,
      });
      continue;
    }
    if (data.byteLength > maxEntryBytes) {
      results.push({
        entryPath,
        ok: false,
        reason: "oversize",
        errorCode: "entry_oversize",
        message: formatCustomCardError(new CustomCardError("entry_oversize", "", { fileName: baseName, limitMb: Math.round(maxEntryBytes / (1024 * 1024)) })).message,
      });
      continue;
    }
    actualTotalBytes += data.byteLength;
    if (actualTotalBytes > maxTotalBytes) {
      throw new CustomCardError("zip_total_too_large", "压缩包解压总大小超过上限。");
    }
    try {
      const { manifest, media } = await readGccardArchive(data);
      results.push({ entryPath, ok: true, manifest, media });
    } catch (error) {
      results.push({
        entryPath,
        ok: false,
        reason: "invalid",
        errorCode: error instanceof CustomCardError ? error.code : "corrupt_data",
        message: formatCustomCardError(error, "corrupt_data").message,
      });
    }
  }
  return results;
}
