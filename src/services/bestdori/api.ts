import { parseBestdoriFileList } from "./explorerParsing";
import { sentBytes } from "../../nativeByteChannel";
import { isPlainRecord as isRecord } from "../../isRecord";
import { bytesFromIpc, encodeBase64 } from "../../base64";
import { readDownloadBody } from "../download";
import { downloadActivity } from "../downloadActivity";
import { UserFacingError, wrappedFailure } from "../userFacingError";
import { isNetworkUnreachable } from "../downloadError";
import { downloadBytes } from "../download";
import { appLog } from "../../logging/applicationLogger";
import {
  parseBestdoriCommunityListResponse, parseBestdoriCreatePostResponse, parseBestdoriPostDetailResponse, parseBestdoriPostTagSearchResponse,
  parseBestdoriUploadPrepareResponse, parseBestdoriUploadResponse, parseBestdoriUploadStatusResponse,
  type BestdoriCommunityListResponse, type BestdoriCreatePostResponse, type BestdoriPostContentSegment, type BestdoriPostDetailResponse,
  type BestdoriPostSong, type BestdoriPostTag, type BestdoriPostTagSearchResponse, type BestdoriUploadPrepareResponse,
  type BestdoriUploadResponse, type BestdoriUploadStatusResponse, type BestdoriUserTitle,
} from "./postParsing";
import {
  parseBestdoriBandsAll1, parseBestdoriLlsifMisc, parseBestdoriSongIndex, parseBestdoriSongInfo,
  type BestdoriBandsAll1, type BestdoriLlsifMisc, type BestdoriPerServerValue, type BestdoriSongDifficultyIndex,
  type BestdoriSongIndex, type BestdoriSongInfo, type BestdoriSongMusicVideo,
} from "./songParsing";
import { parseAyachanUploadResponse, parseNotGarupaUploadFailure, parseNotGarupaUploadSuccess, parseSonolusItemDetails,
  parseSonolusItemList, parseSonolusLevelItem, type NotGarupaUploadFailure, type SonolusLevelItem } from "./sonolusParsing";
export type * from "./postParsing";
export { isBestdoriChartPost } from "./postParsing";
export type * from "./songParsing";
export type * from "./sonolusParsing";
import type { OfficialSongInfo } from "../officialMusicLibrary";

/** Song data the resource and import helpers read: a Bestdori song, or an official library song built from the master. */
export type SongResourceInfo = BestdoriSongInfo | OfficialSongInfo;
import {
  invokeTauriCommand,
  isTauriRuntimeEnvironment,
} from "./transport";

const BESTDORI_ROOT = "https://bestdori.com";
export type BestdoriAssetServer = "jp" | "en" | "tw" | "cn" | "kr";
export type BestdoriAssetFamily =
  | "noteskin"
  | "fieldskin"
  | "bgskin"
  | "judgeskin"
  | "tapeffect"
  | "stageskin"
  | "tapseskin"
  | "sound-common"
  | "bgm"
  | "musicjacket"
  | "movie-mv";

export const BESTDORI_ASSET_SERVERS: readonly BestdoriAssetServer[] = ["jp", "en", "tw", "cn", "kr"];
export const DEFAULT_BESTDORI_ASSET_SERVER: BestdoriAssetServer = "jp";

export interface BestdoriUserMeResponse {
  result: boolean;
  username?: string | null;
  nickname?: string | null;
  titles: BestdoriUserTitle[];
  email?: string | null;
  messageCount?: number | null;
}

export type BestdoriOfficialChartDifficulty = "easy" | "normal" | "hard" | "expert" | "special";
export type BestdoriSongServerIndex = 0 | 1 | 2 | 3 | 4;
export type BestdoriSongServerName = "jp" | "en" | "tw" | "cn" | "kr";

export interface BestdoriSongMovieResource {
  logicalPath: string;
  url: string;
  title: string | null;
}

export interface BestdoriSongResourceUrls {
  server: BestdoriSongServerName;
  audioUrl: string;
  audioLogicalPath: string;
  jacketUrl: string;
  jacketLogicalPath: string;
  mvUrl: string | null;
  mvLogicalPath: string | null;
  movies: readonly BestdoriSongMovieResource[];
}

export interface BestdoriOfficialChartImportPayload {
  chartId: number;
  difficulty: BestdoriOfficialChartDifficulty;
  /** The original BMS text. */
  bms: string;
  commandBms?: string;
  songInfo: SongResourceInfo;
  bands: BestdoriBandsAll1;
  resources: BestdoriSongResourceUrls;
  metadata: {
    /** The master's musicDataType for an official library song; null for Bestdori song data, which has no such mark. */
    isFullLength: boolean | null;
    title: string;
    artist: string;
    charter: string;
    difficulty: "EASY" | "NORMAL" | "HARD" | "EXPERT" | "SPECIAL";
    difficultyLevel: string;
    offsetMs: number;
    mvOffsetMs: number;
  };
  audioFileName: string;
}

export interface BestdoriCreateCommunityChartPostPayload {
  title?: string;
  artists?: string;
  diff?: number;
  level?: number;
  chart: unknown;
  content: BestdoriPostContentSegment[];
  song?: BestdoriPostSong;
  tags: BestdoriPostTag[];
  categoryName?: string;
  categoryId?: string;
}

export interface BestdoriCommunitySongResourceUrls {
  type: BestdoriPostSong["type"];
  songId: number | null;
  audioUrl: string | null;
  coverUrl: string | null;
}

export interface SonolusUploadLevelParams {
  title: string;
  chart: string;
  chartFileName?: string;
  bgmFileName: string;
  bgmFileBytes: ArrayBuffer | Uint8Array;
  bgmMimeType?: string;
  coverFileName?: string;
  coverFileBytes?: ArrayBuffer | Uint8Array;
  coverMimeType?: string;
  artists?: string;
  author?: string;
  description?: string;
  tags?: string[];
  difficulty?: number;
  lifetime?: number;
  hidden?: boolean;
}

export type RequestHostScope = "bestdori" | "sonolus" | "community-media";
/** Hosts of community song media outside Bestdori (osu! covers and audio, LLSIF assets). */
const COMMUNITY_MEDIA_HOSTS = ["assets.ppy.sh", "beatconnect.io", "card.ganbaru.by"];
/** The scope a community song's media URL downloads under; null for hosts outside both. */
export function communitySongMediaHostScope(url: string): "bestdori" | "community-media" | null {
  let host: string;
  try { const parsed = new URL(url); if (parsed.protocol !== "https:") return null; host = parsed.host.toLowerCase(); }
  catch { return null; }
  return host === "bestdori.com" || host === "www.bestdori.com" ? "bestdori" : COMMUNITY_MEDIA_HOSTS.includes(host) ? "community-media" : null;
}

const BESTDORI_SONG_SERVER_NAME_MAP: Readonly<Record<BestdoriSongServerIndex, BestdoriSongServerName>> = {
  0: "jp",
  1: "en",
  2: "tw",
  3: "cn",
  4: "kr",
};
const BESTDORI_CHART_DIFFICULTY_TO_INDEX: Readonly<Record<BestdoriOfficialChartDifficulty, BestdoriSongDifficultyIndex>> = {
  easy: "0",
  normal: "1",
  hard: "2",
  expert: "3",
  special: "4",
};
const BESTDORI_CHART_DIFFICULTY_TO_METADATA: Readonly<
  Record<BestdoriOfficialChartDifficulty, "EASY" | "NORMAL" | "HARD" | "EXPERT" | "SPECIAL">
> = {
  easy: "EASY",
  normal: "NORMAL",
  hard: "HARD",
  expert: "EXPERT",
  special: "SPECIAL",
};
const BESTDORI_ASSETS_ROOT = "https://bestdori.com/assets";
// The Bestdori front end reads LLSIF assets from card.niconi.co.ni/asset/, which now redirects
// permanently to card.ganbaru.by/asset/.
const BESTDORI_LLSIF_ASSET_ROOT = "https://card.ganbaru.by/asset";
const BESTDORI_LLSIF_MISC_INDEX = 10;
const BESTDORI_COMMUNITY_DEFAULT_CATEGORY_NAME = "SELF_POST";
const BESTDORI_COMMUNITY_DEFAULT_CATEGORY_ID = "chart";
const BESTDORI_COMMUNITY_POST_REQUIRED_FIELDS = [
  "categoryName",
  "categoryId",
  "title",
  "artists",
  "diff",
  "level",
  "chart",
  "content",
  "song",
  "tags",
] as const;
const BESTDORI_UPLOAD_PREPARE_ENDPOINT = "https://bestdori.com/api/upload/prepare";
const BESTDORI_UPLOAD_ENDPOINT = "https://bestdori.com/api/upload";
export const SONOLUS_TEST_SERVER_ROOT = "https://sonolus.ayachan.fun/test";
export const NOTGARUPA_SERVER_ROOT = "https://notgarupa.sov8.cn";
const SONOLUS_TEST_LEVELS_ENDPOINT = `${SONOLUS_TEST_SERVER_ROOT}/sonolus/levels`;
export const BESTDORI_OFFICIAL_CHART_TEAM = "=BANDORI OFFICIAL CHART TEAM=";

export function normalizeBestdoriAssetServer(value: string | null | undefined): BestdoriAssetServer {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (BESTDORI_ASSET_SERVERS as readonly string[]).includes(normalized)
    ? (normalized as BestdoriAssetServer)
    : DEFAULT_BESTDORI_ASSET_SERVER;
}

/** An error answer from a host in the browser build, as the user reads it; the request's label goes to the log. */
function httpStatusError(label: string, status: number, hostScope: RequestHostScope = "bestdori"): UserFacingError {
  appLog("warn", "bestdori.http-status", { label, status, hostScope });
  return new UserFacingError(hostScope === "sonolus" ? `无法连接测试服（HTTP ${status}），请稍后重试。`
    : hostScope === "community-media" ? `无法下载试听音频（HTTP ${status}），请稍后重试。`
    : `无法连接 Bestdori（HTTP ${status}），请稍后重试。`);
}

function ensureBestdoriBackendAvailable(): void {
  if (!isTauriRuntimeEnvironment()) {
    throw new UserFacingError("网页版暂不支持 Bestdori 账号功能，请使用桌面版。");
  }
}

function normalizeBestdoriOfficialChartDifficulty(
  difficulty: string,
): BestdoriOfficialChartDifficulty {
  const normalized = difficulty.trim().toLowerCase();
  if (
    normalized !== "easy"
    && normalized !== "normal"
    && normalized !== "hard"
    && normalized !== "expert"
    && normalized !== "special"
  ) {
    throw new Error("official difficulty must be one of easy/normal/hard/expert/special");
  }
  return normalized;
}

function normalizeBestdoriSongId(songId: number): number {
  const normalized = Math.trunc(Number(songId));
  if (!Number.isFinite(normalized) || normalized < 1) {
    throw new Error("song id must be a positive integer");
  }
  return normalized;
}

function normalizeBestdoriPostId(postId: number): number {
  const normalized = Math.trunc(Number(postId));
  if (!Number.isFinite(normalized) || normalized < 1) {
    throw new Error("post id must be a positive integer");
  }
  return normalized;
}

function normalizeBestdoriNonNegativeInteger(value: number, label: string): number {
  const normalized = Math.trunc(Number(value));
  if (!Number.isFinite(normalized) || normalized < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return normalized;
}

function normalizeBestdoriPostDiff(value: number): number {
  const normalized = Math.trunc(Number(value));
  if (!Number.isFinite(normalized) || normalized < 0 || normalized > 4) {
    throw new Error("post diff must be an integer within [0, 4]");
  }
  return normalized;
}

function normalizeBestdoriPostLevel(value: number): number {
  const normalized = Math.trunc(Number(value));
  if (!Number.isFinite(normalized) || normalized < 1) {
    throw new Error("post level must be a positive integer");
  }
  return normalized;
}

function normalizeBestdoriFileHash(hash: string): string {
  const normalized = hash.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(normalized)) {
    throw new Error("bestdori file hash must be a lowercase SHA-1 hex string");
  }
  return normalized;
}

function normalizeBestdoriUploadFileName(fileName: string): string {
  const normalized = fileName.trim();
  if (!normalized) {
    throw new Error("bestdori upload fileName cannot be empty");
  }
  return normalized;
}

function normalizeBestdoriUploadFileSize(size: number): number {
  const normalized = Math.trunc(Number(size));
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new Error("bestdori upload file size must be a positive integer");
  }
  return normalized;
}

function normalizeBestdoriFileBytes(value: ArrayBuffer | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  return new Uint8Array(value);
}

function trimNonEmptyStringOrNull(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function ensureCommunityPostPayloadField(
  payload: Record<string, unknown>,
  field: typeof BESTDORI_COMMUNITY_POST_REQUIRED_FIELDS[number],
): unknown {
  if (!Object.prototype.hasOwnProperty.call(payload, field)) {
    throw new Error(`community post payload missing required field: ${field}`);
  }
  const value = payload[field];
  if (value === undefined || value === null) {
    throw new Error(`community post payload field cannot be null/undefined: ${field}`);
  }
  return value;
}

function validateCommunityPostSongPayload(songValue: unknown): void {
  if (!isRecord(songValue)) {
    throw new Error("community post payload field 'song' must be an object");
  }
  const type = songValue.type;
  if (type === "custom") {
    if (!Object.prototype.hasOwnProperty.call(songValue, "audio") || typeof songValue.audio !== "string") {
      throw new Error("community post payload song.custom.audio must be a string field");
    }
    if (!Object.prototype.hasOwnProperty.call(songValue, "cover") || typeof songValue.cover !== "string") {
      throw new Error("community post payload song.custom.cover must be a string field");
    }
    return;
  }
  if (type === "bandori" || type === "llsif") {
    if (!Object.prototype.hasOwnProperty.call(songValue, "id")) {
      throw new Error(`community post payload song.${type}.id is required`);
    }
    const id = Number(songValue.id);
    if (!Number.isFinite(id) || Math.trunc(id) < 1) {
      throw new Error(`community post payload song.${type}.id must be a positive integer`);
    }
    return;
  }
  throw new Error("community post payload song.type must be one of custom/bandori/llsif");
}

function validateCommunityPostContentPayload(contentValue: unknown): void {
  if (!Array.isArray(contentValue) || contentValue.length <= 0) {
    throw new Error("community post payload field 'content' must be a non-empty array");
  }
  contentValue.forEach((segment, index) => {
    if (!isRecord(segment)) {
      throw new Error(`community post payload content[${index}] must be an object`);
    }
    if (typeof segment.type !== "string" || segment.type.trim().length <= 0) {
      throw new Error(`community post payload content[${index}].type must be a non-empty string`);
    }
    Object.entries(segment).forEach(([key, value]) => {
      if (value === undefined || value === null) {
        throw new Error(`community post payload content[${index}].${key} cannot be null/undefined`);
      }
    });
  });
}

function validateCommunityPostTagsPayload(tagsValue: unknown): void {
  if (!Array.isArray(tagsValue)) {
    throw new Error("community post payload field 'tags' must be an array");
  }
  tagsValue.forEach((tag, index) => {
    if (!isRecord(tag)) {
      throw new Error(`community post payload tags[${index}] must be an object`);
    }
    if (typeof tag.type !== "string" || tag.type.trim().length <= 0) {
      throw new Error(`community post payload tags[${index}].type must be a non-empty string`);
    }
    if (typeof tag.data !== "string" || tag.data.trim().length <= 0) {
      throw new Error(`community post payload tags[${index}].data must be a non-empty string`);
    }
  });
}

function validateBestdoriCommunityChartPostRequestPayload(payload: Record<string, unknown>): void {
  BESTDORI_COMMUNITY_POST_REQUIRED_FIELDS.forEach((field) => {
    ensureCommunityPostPayloadField(payload, field);
  });

  const categoryName = ensureCommunityPostPayloadField(payload, "categoryName");
  if (typeof categoryName !== "string" || categoryName.trim().length <= 0) {
    throw new Error("community post payload categoryName must be a non-empty string");
  }
  const categoryId = ensureCommunityPostPayloadField(payload, "categoryId");
  if (typeof categoryId !== "string" || categoryId.trim().length <= 0) {
    throw new Error("community post payload categoryId must be a non-empty string");
  }

  const title = ensureCommunityPostPayloadField(payload, "title");
  if (typeof title !== "string") {
    throw new Error("community post payload title must be a string");
  }
  const artists = ensureCommunityPostPayloadField(payload, "artists");
  if (typeof artists !== "string") {
    throw new Error("community post payload artists must be a string");
  }

  const diff = ensureCommunityPostPayloadField(payload, "diff");
  const diffNumber = Number(diff);
  if (!Number.isFinite(diffNumber) || Math.trunc(diffNumber) < 0 || Math.trunc(diffNumber) > 4) {
    throw new Error("community post payload diff must be an integer within [0, 4]");
  }
  const level = ensureCommunityPostPayloadField(payload, "level");
  const levelNumber = Number(level);
  if (!Number.isFinite(levelNumber) || Math.trunc(levelNumber) < 1) {
    throw new Error("community post payload level must be a positive integer");
  }

  validateCommunityPostContentPayload(ensureCommunityPostPayloadField(payload, "content"));
  validateCommunityPostSongPayload(ensureCommunityPostPayloadField(payload, "song"));
  validateCommunityPostTagsPayload(ensureCommunityPostPayloadField(payload, "tags"));
}

function buildBestdoriLlsifAssetUrl(assetPath: unknown): string | null {
  const normalized = trimNonEmptyStringOrNull(assetPath);
  if (!normalized) {
    return null;
  }
  if (/^https?:\/\//i.test(normalized)) {
    return normalized;
  }
  return `${BESTDORI_LLSIF_ASSET_ROOT}/${normalized.replace(/^\/+/, "")}`;
}

function isNonEmptyPerServerString(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function resolveBestdoriSongServerIndex(songInfo: SongResourceInfo): BestdoriSongServerIndex {
  const candidates: Array<BestdoriPerServerValue<string> | undefined> = [
    songInfo.publishedAt,
    songInfo.closedAt,
    songInfo.musicTitle,
    songInfo.howToGet,
    songInfo.ruby,
    songInfo.phonetic,
    songInfo.lyricist,
    songInfo.composer,
    songInfo.arranger,
  ];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    for (let index = 0 as BestdoriSongServerIndex; index <= 4; index = (index + 1) as BestdoriSongServerIndex) {
      if (isNonEmptyPerServerString(candidate[index])) {
        return index;
      }
    }
  }
  throw new Error("unable to resolve song server from song info");
}

function normalizeBestdoriAssetSegment(value: unknown, label: string, allowSpaces = false): string {
  if (typeof value !== "string") throw new Error(`${label} is unavailable`);
  const normalized = value.trim();
  if (!(allowSpaces ? /^[A-Za-z0-9._ -]+$/ : /^[A-Za-z0-9._-]+$/).test(normalized) || normalized === "." || normalized === "..") {
    throw new Error(`${label} is not a safe provider-native asset segment`);
  }
  return normalized;
}

function formatBestdoriSongId(songId: number): string {
  return String(songId).padStart(3, "0");
}

function resolveBestdoriSongJacketFolderIndex(songId: number): string {
  const bucket = Math.ceil(songId / 10) * 10;
  return String(bucket).padStart(2, "0");
}

function resolveBestdoriSongJacketImageName(songInfo: SongResourceInfo): string {
  if (!Array.isArray(songInfo.jacketImage) || songInfo.jacketImage.length === 0) {
    throw new Error("song info missing jacketImage");
  }
  const value = songInfo.jacketImage[songInfo.jacketImage.length - 1];
  if (!value || typeof value !== "string") {
    throw new Error("song info jacketImage last entry is invalid");
  }
  return value;
}

function resolveBestdoriSongMusicVideos(songInfo: SongResourceInfo): Record<string, SongResourceInfoVideo> {
  return songInfo.musicVideos ?? {};
}
type SongResourceInfoVideo = BestdoriSongMusicVideo | OfficialSongInfo["musicVideos"][string];
/** Bestdori MVs title per server; official library MVs carry the master row's single title. */
function resolveMusicVideoTitle(video: SongResourceInfoVideo): string | null {
  return typeof video.title === "string" ? video.title.trim() || null : resolveFirstNonEmptyPerServerValue(video.title);
}

function resolveFirstNonEmptyPerServerValue(value: BestdoriPerServerValue<string> | undefined): string | null {
  if (!value) {
    return null;
  }
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item === "string") {
      const normalized = item.trim();
      if (normalized.length > 0) {
        return normalized;
      }
    }
  }
  return null;
}

function resolveBestdoriSongTitle(songInfo: SongResourceInfo): string {
  return resolveFirstNonEmptyPerServerValue(songInfo.musicTitle) ?? "Untitled";
}

function resolveBestdoriBandArtist(songInfo: SongResourceInfo, bands: BestdoriBandsAll1): string {
  const bandIdKey = String(Math.trunc(Number(songInfo.bandId)));
  const band = bands[bandIdKey];
  if (band && Array.isArray(band.bandName)) {
    const resolved = resolveFirstNonEmptyPerServerValue(band.bandName);
    if (resolved) {
      return resolved;
    }
  }
  return "Unknown Artist";
}

function resolveBestdoriSongDifficultyLevel(
  songInfo: SongResourceInfo,
  difficulty: BestdoriOfficialChartDifficulty,
): string {
  const index = BESTDORI_CHART_DIFFICULTY_TO_INDEX[difficulty];
  const level = songInfo.difficulty?.[index]?.playLevel;
  if (Number.isFinite(level) && Number(level) > 0) {
    return String(Math.round(Number(level)));
  }
  return "1";
}

// Solo Live uses the persisted MV seq, seq 1 when none is stored; the editor stores none.
const ORIGINAL_DEFAULT_MV_SEQ = 1;
function resolveOriginalMusicVideoKey(songInfo: SongResourceInfo): string | null {
  const videos = resolveBestdoriSongMusicVideos(songInfo);
  // Bestdori MVs have no seq; only official library songs carry the master row's.
  return Object.keys(videos).find(key => { const video = videos[key]; return !!video && "seq" in video && video.seq === ORIGINAL_DEFAULT_MV_SEQ; }) ?? null;
}

function resolveBestdoriSongMvOffsetMs(songInfo: SongResourceInfo): number {
  const key = resolveOriginalMusicVideoKey(songInfo);
  // The original MusicVideoModel reads zero delay when no master row matches the seq.
  if (key === null) {
    return 0;
  }
  const rawOffset = Number(resolveBestdoriSongMusicVideos(songInfo)[key]?.musicStartDelayMilliseconds);
  if (!Number.isFinite(rawOffset)) {
    return 0;
  }
  return Math.round(rawOffset);
}

function resolveBestdoriSongAudioFileName(songId: number, songInfo: SongResourceInfo): string {
  const bgmFile = typeof songInfo.bgmFile === "string" ? songInfo.bgmFile.trim() : "";
  if (bgmFile.length > 0) {
    return bgmFile.toLowerCase().endsWith(".mp3") ? bgmFile : `${bgmFile}.mp3`;
  }
  return `bgm${formatBestdoriSongId(songId)}.mp3`;
}

export async function bestdoriLogin(username: string, password: string): Promise<BestdoriUserMeResponse> {
  ensureBestdoriBackendAvailable();
  const normalizedUsername = username.trim();
  const normalizedPassword = password.trim();
  if (!normalizedUsername) {
    throw new Error("username cannot be empty");
  }
  if (!normalizedPassword) {
    throw new Error("password cannot be empty");
  }
  return invokeTauriCommand<BestdoriUserMeResponse>("bestdori_login", {
    username: normalizedUsername,
    password: normalizedPassword,
  });
}

export async function bestdoriLogout(): Promise<void> {
  ensureBestdoriBackendAvailable();
  return invokeTauriCommand<void>("bestdori_logout");
}

/**
 * The stored login as Bestdori sees it now: signed in, never signed in, expired (the server no
 * longer accepts it; it has been cleared), or unverified when Bestdori could not be reached.
 */
export type BestdoriSession =
  | { status: "signed-in"; me: BestdoriUserMeResponse }
  | { status: "signed-out" }
  | { status: "expired" }
  | { status: "unverified"; me: BestdoriUserMeResponse | null; error: string };
export const BESTDORI_SESSION_EXPIRED_MESSAGE = "Bestdori 登录已失效，请重新登录。";
const sessionExpiredListeners = new Set<() => void>();
/** Called whenever a check finds the stored login expired, wherever the check was made. */
export function onBestdoriSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => { sessionExpiredListeners.delete(listener); };
}
export async function bestdoriCheckSession(): Promise<BestdoriSession> {
  ensureBestdoriBackendAvailable();
  const session = await invokeTauriCommand<BestdoriSession>("bestdori_get_me");
  if (session.status === "expired") for (const listener of [...sessionExpiredListeners]) listener();
  return session;
}

async function requestBestdoriJson<T>(
  endpoint: string,
  label: string,
  options?: { hostScope?: RequestHostScope },
): Promise<T> {
  const normalizedEndpoint = endpoint.trim();
  if (!normalizedEndpoint) {
    throw new Error(`${label} endpoint is empty`);
  }
  if (isTauriRuntimeEnvironment()) {
    return invokeTauriCommand<T>("bestdori_fetch_json", {
      url: normalizedEndpoint,
      hostScope: options?.hostScope ?? "bestdori",
    });
  }
  return JSON.parse(new TextDecoder().decode(await downloadBytes(normalizedEndpoint))) as T;
}

export async function fetchBestdoriJson<T>(endpoint: string, label = "bestdori json"): Promise<T> {
  const normalizedEndpoint = endpoint.trim();
  const absoluteEndpoint = normalizedEndpoint.startsWith("/")
    ? `${BESTDORI_ROOT}${normalizedEndpoint}`
    : normalizedEndpoint;
  return requestBestdoriJson<T>(absoluteEndpoint, label);
}

/** An upload's file as its command takes it: through the Android byte channel where there is one, else base64. */
async function sentFile(bytes: Uint8Array): Promise<{ uploadToken: string } | { fileBase64: string }> {
  const sent = await sentBytes(bytes, encodeBase64);
  return "uploadToken" in sent ? sent : { fileBase64: sent.base64 };
}

async function requestBestdoriPostJson<T>(
  endpoint: string,
  label: string,
  payload: Record<string, unknown>,
  /** `progress`: the response is a download the application shows progress for. */
  options?: { hostScope?: RequestHostScope; progress?: boolean },
): Promise<T> {
  const normalizedEndpoint = endpoint.trim();
  if (!normalizedEndpoint) {
    throw new Error(`${label} endpoint is empty`);
  }
  if (isTauriRuntimeEnvironment()) {
    return invokeTauriCommand<T>("bestdori_post_json", {
      url: normalizedEndpoint,
      payload,
      hostScope: options?.hostScope ?? "bestdori",
      progress: options?.progress === true,
    });
  }
  const activity = options?.progress ? downloadActivity.begin() : undefined;
  try {
    const response = await fetch(normalizedEndpoint, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json;charset=UTF-8",
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw httpStatusError(label, response.status, options?.hostScope);
    }
    const bytes = await readDownloadBody(response, activity);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } finally { activity?.finish(); }
}

interface RequestBestdoriPostMultipartFileItem {
  fieldName: string;
  fileName: string;
  fileBytes: Uint8Array;
  mimeType?: string;
}

interface RequestBestdoriPostMultipartFileParams extends RequestBestdoriPostMultipartFileItem {
  fields?: Record<string, string>;
  hostScope?: RequestHostScope;
  files?: RequestBestdoriPostMultipartFileItem[];
}

async function requestBestdoriPostMultipartFileJson<T>(
  endpoint: string,
  label: string,
  params: RequestBestdoriPostMultipartFileParams,
): Promise<T> {
  const normalizedEndpoint = endpoint.trim();
  if (!normalizedEndpoint) {
    throw new Error(`${label} endpoint is empty`);
  }
  const files = params.files ?? [
    {
      fieldName: params.fieldName,
      fileName: params.fileName,
      fileBytes: params.fileBytes,
      mimeType: params.mimeType,
    },
  ];
  if (files.length <= 0) {
    throw new Error(`${label} files cannot be empty`);
  }
  for (const file of files) {
    if (file.fileBytes.length <= 0) {
      throw new Error(`${label} fileBytes cannot be empty`);
    }
  }

  if (isTauriRuntimeEnvironment()) {
    return invokeTauriCommand<T>("bestdori_post_multipart_file", {
      params: {
        url: normalizedEndpoint,
        files: await Promise.all(files.map(async (file) => ({
          fieldName: file.fieldName,
          fileName: file.fileName,
          ...await sentFile(file.fileBytes),
          mimeType: trimNonEmptyStringOrNull(file.mimeType) ?? null,
        }))),
        fields: params.fields ?? null,
        hostScope: params.hostScope ?? "bestdori",
      },
    });
  }

  const formData = new FormData();
  if (params.fields) {
    for (const [key, value] of Object.entries(params.fields)) {
      const normalizedKey = key.trim();
      if (!normalizedKey) {
        continue;
      }
      formData.append(normalizedKey, value);
    }
  }
  for (const file of files) {
    const mimeType = trimNonEmptyStringOrNull(file.mimeType);
    const fileBlob = mimeType
      ? new Blob([file.fileBytes], { type: mimeType })
      : new Blob([file.fileBytes]);
    formData.append(file.fieldName, fileBlob, file.fileName);
  }
  const response = await fetch(normalizedEndpoint, {
    method: "POST",
    cache: "no-store",
    body: formData,
  });
  if (!response.ok) {
    throw httpStatusError(label, response.status, params.hostScope);
  }
  return response.json() as Promise<T>;
}

async function requestBestdoriBinary(
  endpoint: string,
  label: string,
  options?: { hostScope?: RequestHostScope },
): Promise<Uint8Array<ArrayBuffer>> {
  const normalizedEndpoint = endpoint.trim();
  if (!normalizedEndpoint) {
    throw new Error(`${label} endpoint is empty`);
  }
  if (isTauriRuntimeEnvironment()) {
    const bytes = bytesFromIpc(await invokeTauriCommand<unknown>("bestdori_fetch_binary", {
      url: normalizedEndpoint,
      hostScope: options?.hostScope ?? "bestdori",
    }));
    if (bytes === null) throw new Error(`${label} returned malformed binary data`);
    return bytes;
  }
  return new Uint8Array(await downloadBytes(normalizedEndpoint));
}

/** A package file fetched for installation: its bytes, or the token of the copy the platform staged in its store. */
type FetchedInstallFile =
  | { readonly bytes: Uint8Array; readonly byteLength: number }
  | { readonly stagedToken: string; readonly byteLength: number };

/**
 * Fetches one file of a resource package. Under Tauri the file is downloaded straight into the resource store
 * and only a token comes back; the install that follows names it.
 */
export async function fetchBestdoriInstallFile(url: string, label: string): Promise<FetchedInstallFile> {
  const normalizedEndpoint = url.trim();
  if (!normalizedEndpoint) throw new Error(`${label} endpoint is empty`);
  if (isTauriRuntimeEnvironment()) {
    const staged = await invokeTauriCommand<{ token: string; byteLength: number }>("bestdori_fetch_to_resource_stage", {
      url: normalizedEndpoint,
      hostScope: "bestdori",
    });
    return { stagedToken: staged.token, byteLength: staged.byteLength };
  }
  const bytes = new Uint8Array(await downloadBytes(normalizedEndpoint));
  return { bytes, byteLength: bytes.byteLength };
}

/** Drops staged copies that will not be installed after all: the rest of their package failed to download. */
export async function discardBestdoriInstallFiles(files: readonly object[]): Promise<void> {
  const tokens = files.flatMap(file => "stagedToken" in file && typeof file.stagedToken === "string" ? [file.stagedToken] : []);
  if (tokens.length === 0) return;
  // Left behind, they are removed when the resource store next starts.
  await invokeTauriCommand<void>("resource_discard_staged_downloads", { tokens }).catch(() => {});
}

// Song previews download a chart's full audio; keep the latest few by URL so the live start
// that follows reuses the same bytes instead of fetching them again.
const PREFETCHED_MEDIA_LIMIT = 4;
const prefetchedMedia = new Map<string, Uint8Array>();
function prefetched(url: string): Uint8Array | undefined {
  const bytes = prefetchedMedia.get(url);
  if (bytes !== undefined) { prefetchedMedia.delete(url); prefetchedMedia.set(url, bytes); }
  return bytes;
}
function rememberPrefetched(url: string, bytes: Uint8Array): void {
  prefetchedMedia.delete(url); prefetchedMedia.set(url, bytes);
  while (prefetchedMedia.size > PREFETCHED_MEDIA_LIMIT) prefetchedMedia.delete(prefetchedMedia.keys().next().value!);
}

/**
 * Background song-preview download: no download screen, and aborting the signal drops the
 * in-flight request. Resolves to null when aborted.
 */
export function hasSongPreviewMedia(url: string): boolean { return prefetchedMedia.has(url); }

export async function fetchSongPreviewMedia(url: string, hostScope: RequestHostScope, signal: AbortSignal): Promise<Uint8Array | null> {
  const cached = prefetched(url);
  if (cached !== undefined) return cached;
  if (signal.aborted) return null;
  let bytes: Uint8Array | null;
  if (isTauriRuntimeEnvironment()) {
    const requestId = crypto.randomUUID();
    const cancel = () => { void invokeTauriCommand("bestdori_cancel_background_fetch", { requestId }).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const received = await invokeTauriCommand<unknown>("bestdori_fetch_binary_background", { url, hostScope, requestId });
      bytes = received === null ? null : bytesFromIpc(received);
      if (received !== null && bytes === null) throw new Error("song preview returned malformed binary data");
    } finally { signal.removeEventListener("abort", cancel); }
  } else {
    const activity = downloadActivity.begin({ background: true });
    try {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok) throw httpStatusError("song preview", response.status, hostScope);
      bytes = new Uint8Array(await readDownloadBody(response, activity));
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    } finally { activity.finish(); }
  }
  // A transfer that finished as it was superseded is still kept for a later selection or start.
  if (bytes !== null) rememberPrefetched(url, bytes);
  return signal.aborted ? null : bytes;
}

export async function fetchBestdoriFileBlob(
  url: string,
  mimeType: string,
  label = "bestdori file",
  hostScope: RequestHostScope = "bestdori",
): Promise<Blob> {
  const cached = prefetched(url);
  if (cached !== undefined) return new Blob([Uint8Array.from(cached)], { type: mimeType });
  return new Blob([await requestBestdoriBinary(url, label, { hostScope })], { type: mimeType });
}

export function buildBestdoriUploadedFileUrl(fileHash: string): string {
  const normalizedHash = normalizeBestdoriFileHash(fileHash);
  return `https://bestdori.com/api/upload/file/${normalizedHash}`;
}

export async function prepareBestdoriFileUpload(
  hash: string,
  size: number,
  options?: { ver?: number },
): Promise<BestdoriUploadPrepareResponse> {
  const normalizedHash = normalizeBestdoriFileHash(hash);
  const normalizedSize = normalizeBestdoriUploadFileSize(size);
  const normalizedVersion = normalizeBestdoriNonNegativeInteger(options?.ver ?? 3, "upload version");
  return parseBestdoriUploadPrepareResponse(await requestBestdoriPostJson<unknown>(
    BESTDORI_UPLOAD_PREPARE_ENDPOINT,
    "bestdori upload prepare",
    {
      ver: normalizedVersion,
      hash: normalizedHash,
      size: normalizedSize,
    },
  ));
}

export async function uploadBestdoriFile(
  fileName: string,
  fileBytes: ArrayBuffer | Uint8Array,
  options?: { fieldName?: string; mimeType?: string },
): Promise<BestdoriUploadResponse> {
  const normalizedFileName = normalizeBestdoriUploadFileName(fileName);
  const normalizedBytes = normalizeBestdoriFileBytes(fileBytes);
  const fieldName = normalizeBestdoriUploadFileName(options?.fieldName ?? "file");
  return parseBestdoriUploadResponse(await requestBestdoriPostMultipartFileJson<unknown>(
    BESTDORI_UPLOAD_ENDPOINT,
    "bestdori upload file",
    {
      fieldName,
      fileName: normalizedFileName,
      fileBytes: normalizedBytes,
      mimeType: options?.mimeType,
    },
  ));
}

export async function fetchBestdoriFileUploadStatus(hash: string): Promise<BestdoriUploadStatusResponse> {
  const normalizedHash = normalizeBestdoriFileHash(hash);
  const endpoint = `https://bestdori.com/api/upload/status/${normalizedHash}`;
  return parseBestdoriUploadStatusResponse(await requestBestdoriJson<unknown>(endpoint, "bestdori upload status"));
}

function normalizeSonolusUploadTitle(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error("sonolus level title cannot be empty");
  }
  return normalized;
}

function normalizeSonolusUploadChart(value: string): string {
  if (typeof value !== "string" || value.trim().length <= 0) {
    throw new Error("sonolus level chart cannot be empty");
  }
  return value;
}

function normalizeSonolusUploadDifficulty(value: number | undefined): number {
  const normalized = Math.trunc(Number(value ?? 25));
  if (!Number.isFinite(normalized) || normalized < 0) {
    throw new Error("sonolus level difficulty must be a non-negative integer");
  }
  return normalized;
}

function normalizeSonolusUploadLifetime(value: number | undefined): number {
  const normalized = Math.trunc(Number(value ?? 21600));
  if (!Number.isFinite(normalized) || normalized < 1) {
    throw new Error("sonolus level lifetime must be a positive integer");
  }
  return normalized;
}

export async function uploadSonolusLevel(params: SonolusUploadLevelParams): Promise<string> {
  const title = normalizeSonolusUploadTitle(params.title);
  const chart = normalizeSonolusUploadChart(params.chart);
  const difficulty = normalizeSonolusUploadDifficulty(params.difficulty);
  const lifetime = normalizeSonolusUploadLifetime(params.lifetime);
  const bgmFileName = normalizeBestdoriUploadFileName(params.bgmFileName);
  const bgmFileBytes = normalizeBestdoriFileBytes(params.bgmFileBytes);
  if (bgmFileBytes.length <= 0) {
    throw new UserFacingError("歌曲音频文件为空，请重新上传音频。");
  }
  const fields: Record<string, string> = {
    title,
    chart,
    difficulty: String(difficulty),
    lifetime: String(lifetime),
  };
  if (params.hidden === true) {
    fields.hidden = "true";
  }
  const response = await requestBestdoriPostMultipartFileJson<unknown>(
    SONOLUS_TEST_LEVELS_ENDPOINT,
    "sonolus level upload",
    {
      fieldName: "bgm",
      fileName: bgmFileName,
      fileBytes: bgmFileBytes,
      mimeType: params.bgmMimeType,
      fields,
      hostScope: "sonolus",
    },
  );
  return parseAyachanUploadResponse(response);
}

export interface NotGarupaUploadFile {
  fileName: string;
  fileBytes: Uint8Array;
  mimeType: string;
}

export interface NotGarupaUploadLevelParams {
  title: string;
  chart: string;
  bgm: NotGarupaUploadFile;
  cover: NotGarupaUploadFile;
  illustBackground?: NotGarupaUploadFile | null;
  artists: string;
  author: string;
  description: string;
  tags: string[];
  rating: number;
  difficulty: string;
  fullLength: boolean;
  hidden?: boolean;
}

/** The host's view of the upload: HTTP status, the body if it was JSON, and Retry-After. */
interface NotGarupaUploadResponse {
  status: number;
  body: unknown;
  retryAfter: number | null;
}

/**
 * The Tauri backend signs the upload with the key it was built with
 * (server docs/UPLOAD.md); a browser build has no key and cannot upload.
 */
export async function uploadNotGarupaLevel(params: NotGarupaUploadLevelParams): Promise<string> {
  if (!isTauriRuntimeEnvironment()) {
    throw new UserFacingError("网页版暂不支持上传到 NotGarupa，请使用桌面版。");
  }
  const title = normalizeSonolusUploadTitle(params.title);
  const chart = normalizeSonolusUploadChart(params.chart);
  const rating = normalizeSonolusUploadDifficulty(params.rating);
  const fields: Record<string, string> = {
    title,
    rating: String(rating),
    artists: params.artists,
    author: params.author,
    description: params.description,
    tags: JSON.stringify(params.tags),
    difficulty: params.difficulty.toLowerCase(),
  };
  if (params.hidden === true) fields.hidden = "true";
  if (params.fullLength) fields.fullLength = "true";
  const files: { fieldName: string; file: NotGarupaUploadFile }[] = [
    { fieldName: "chart", file: { fileName: "chart.json", fileBytes: new TextEncoder().encode(chart), mimeType: "application/json" } },
    { fieldName: "bgm", file: params.bgm },
    { fieldName: "cover", file: params.cover },
    ...(params.illustBackground ? [{ fieldName: "illustBackground", file: params.illustBackground }] : []),
  ];
  let response: NotGarupaUploadResponse;
  try {
    response = await invokeTauriCommand<NotGarupaUploadResponse>("notgarupa_upload_level", {
      params: {
        fields,
        files: await Promise.all(files.map(async ({ fieldName, file }) => ({
          fieldName,
          fileName: normalizeBestdoriUploadFileName(file.fileName),
          ...await sentFile(file.fileBytes),
          mimeType: trimNonEmptyStringOrNull(file.mimeType),
        }))),
      },
    });
  } catch (error) {
    // No answer from the server at all: said as such, rather than as a bare upload failure.
    if (isNetworkUnreachable(error)) throw new UserFacingError("无法连接 NotGarupa，请检查网络后重试。", error);
    throw error;
  }
  // Both published and pending (waiting for review) levels have their uid.
  if (response.status === 200) return parseNotGarupaUploadSuccess(response.body).uid;
  const failure = parseNotGarupaUploadFailure(response.body);
  // The server found the Bestdori login expired: check it here too, which clears it and tells
  // the account UI, as any expired login does.
  if (failure?.code === "login_expired") void bestdoriCheckSession().catch(() => {});
  throw new UserFacingError(describeNotGarupaUploadFailure(response.status, failure, response.retryAfter));
}

/**
 * Codes whose server text is the message to show (sonolus-notgarupa-server docs/UPLOAD.md):
 * the account, the client version, the signature, a ban and the rate limits.
 */
const NOTGARUPA_UPLOAD_MESSAGE_CODES = new Set(["login_required", "login_expired", "bestdori_unavailable",
  "client_outdated", "invalid_signature", "account_banned", "rate_limited", "uploads_unavailable"]);

function describeNotGarupaUploadFailure(status: number, body: NotGarupaUploadFailure | null, retryAfter: number | null): string {
  if (body?.code && NOTGARUPA_UPLOAD_MESSAGE_CODES.has(body.code) && body.error.trim()) return body.error.trim();
  const detail = body?.error.trim() ? `（${body.error.trim()}）` : "";
  switch (status) {
    case 400: return `上传内容被服务器拒绝${detail}。`;
    case 401: return `上传校验失败，请使用正式版本并确认系统时间准确${detail}。`;
    case 426: return `当前版本过低，请更新到最新版本后再试${detail}。`;
    case 408: return `上传超时，请检查网络后重试${detail}`;
    case 413: return `上传文件过大，超出服务器限制${detail}。`;
    case 429: return retryAfter !== null
      ? `上传过于频繁，请在 ${retryAfter} 秒后重试${detail}`
      : `上传过于频繁，请稍后重试${detail}`;
    case 503: return `服务器暂时无法接受上传，请稍后再试${detail}。`;
    default: return `服务器返回异常（HTTP ${status}）${detail}。`;
  }
}

function scoreFileName(files: readonly string[], name: string): string | undefined {
  if (files.includes(name)) return name;
  const lower = name.toLowerCase();
  const matches = files.filter(file => file.toLowerCase() === lower);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * An official chart's original BMS on Bestdori's asset mirror:
 * musicscore{⌈id / 10⌉ · 10}_rip/{bgmFile}_{difficulty}.txt. Bestdori answers a missing asset
 * with its HTML page, so a body that is not BMS text counts as missing.
 */
export async function fetchBestdoriOfficialBms(
  chartId: number,
  difficulty: BestdoriOfficialChartDifficulty,
  songInfo: SongResourceInfo,
  server: BestdoriSongServerName,
): Promise<Pick<BestdoriOfficialChartImportPayload, "bms" | "commandBms">> {
  const normalizedChartId = normalizeBestdoriSongId(chartId);
  const normalizedDifficulty = normalizeBestdoriOfficialChartDifficulty(difficulty);
  const bgmFile = normalizeBestdoriAssetSegment(songInfo.bgmFile, "song bgmFile", true);
  const bucket = Math.ceil(normalizedChartId / 10) * 10;
  const folder = `musicscore/musicscore${bucket}`;
  const list = await fetchBestdoriJson<unknown>(`/api/explorer/${server}/assets/${folder}.json`)
    .then(value => parseBestdoriFileList(value))
    .catch(error => {
      appLog("warn", "bestdori.official-chart.manifest-failed", { chartId, server, error });
      return undefined;
    });
  const name = `${bgmFile}_${normalizedDifficulty}.txt`;
  const file = list ? scoreFileName(list, name) : name;
  if (!file) throw new UserFacingError("该服务器暂无此难度的官方谱面。");
  const read = async (fileName: string) => {
    const endpoint = `${BESTDORI_ASSETS_ROOT}/${server}/${folder}_rip/${encodeURIComponent(fileName)}`;
    const text = new TextDecoder().decode(await requestBestdoriBinary(endpoint, "bestdori official bms"));
    if (text.trimStart().startsWith("<")) throw new UserFacingError("该服务器暂无此难度的官方谱面。");
    return text;
  };
  const bms = await read(file);
  if (!list) return { bms };
  try {
    const command = scoreFileName(list, `${bgmFile}_command.txt`);
    if (!command) throw new Error("Missing or ambiguous command BMS filename");
    return { bms, commandBms: await read(command) };
  } catch (error) {
    appLog("warn", "bestdori.official-chart.command-download-failed", { chartId, server, error });
    return { bms };
  }
}

// A community chart's cover and audio resolve its song apart, at once: they share the one request in flight.
const songInfoInFlight = new Map<number, Promise<BestdoriSongInfo>>();
export function fetchBestdoriSongInfo(songId: number): Promise<BestdoriSongInfo> {
  const normalizedSongId = normalizeBestdoriSongId(songId);
  let pending = songInfoInFlight.get(normalizedSongId);
  if (!pending) {
    const endpoint = `https://bestdori.com/api/songs/${normalizedSongId}.json`;
    pending = requestBestdoriJson<unknown>(endpoint, "bestdori song info").then(parseBestdoriSongInfo)
      .finally(() => songInfoInFlight.delete(normalizedSongId));
    songInfoInFlight.set(normalizedSongId, pending);
  }
  return pending;
}

async function fetchBestdoriJsonInFull(url: string, label: string): Promise<{ etag: string | null; body: unknown }> {
  if (isTauriRuntimeEnvironment()) {
    const result = await invokeTauriCommand<{ status: "not-modified" } | { status: "fetched"; etag: string | null; body: unknown }>(
      "bestdori_fetch_json_conditional", { url, hostScope: "bestdori", etag: null });
    if (result.status === "not-modified") throw new Error(`${label} 未请求条件下载却得到 304`);
    return { etag: result.etag, body: result.body };
  }
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw httpStatusError(label, response.status);
  return { etag: response.headers.get("ETag"), body: await response.json() };
}

/**
 * A stored Bestdori JSON file revalidated by its ETag: Bestdori answers 304 while the file is
 * unchanged. Without a stored copy the file is fetched in full.
 */
export interface StoredBestdoriJson<T> { etag: string | null; value: T }
/**
 * Full fetches in flight, by URL: callers without a stored copy share one (the Bestdori catalog and the official
 * library both read the song index at startup; two full downloads of it compete on a slow link until one times out).
 */
const unconditionalBestdoriJson = new Map<string, Promise<{ etag: string | null; body: unknown }>>();
async function revalidateBestdoriJson<T>(url: string, label: string, stored: StoredBestdoriJson<T> | undefined,
  parse: (value: unknown) => T): Promise<StoredBestdoriJson<T> & { notModified: boolean }> {
  if (!stored) {
    let pending = unconditionalBestdoriJson.get(url);
    if (!pending) {
      pending = fetchBestdoriJsonInFull(url, label).finally(() => unconditionalBestdoriJson.delete(url));
      unconditionalBestdoriJson.set(url, pending);
    }
    const fetched = await pending;
    return { etag: fetched.etag, value: parse(fetched.body), notModified: false };
  }
  const etag = stored.etag;
  if (isTauriRuntimeEnvironment()) {
    const result = await invokeTauriCommand<{ status: "not-modified" } | { status: "fetched"; etag: string | null; body: unknown }>(
      "bestdori_fetch_json_conditional", { url, hostScope: "bestdori", etag });
    if (result.status === "not-modified") return { ...stored, notModified: true };
    return { etag: result.etag, value: parse(result.body), notModified: false };
  }
  const response = await fetch(url, { cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} });
  if (response.status === 304 && etag) return { ...stored, notModified: true };
  if (!response.ok) throw httpStatusError(label, response.status);
  return { etag: response.headers.get("ETag"), value: parse(await response.json()), notModified: false };
}

/**
 * A Bestdori JSON file revalidated by an ETag alone: on 304 the caller keeps what it derived from the earlier
 * copy, so the body itself need not be stored.
 */
export async function fetchBestdoriJsonIfChanged(endpoint: string, etag: string | undefined, label: string)
  : Promise<{ notModified: true; etag: string } | { notModified: false; etag: string | null; value: unknown }> {
  const url = endpoint.startsWith("/") ? `${BESTDORI_ROOT}${endpoint}` : endpoint;
  if (isTauriRuntimeEnvironment()) {
    const result = await invokeTauriCommand<{ status: "not-modified" } | { status: "fetched"; etag: string | null; body: unknown }>(
      "bestdori_fetch_json_conditional", { url, hostScope: "bestdori", etag: etag ?? null });
    if (result.status === "not-modified") {
      if (!etag) throw new Error(`${label} 未请求条件下载却得到 304`);
      return { notModified: true, etag };
    }
    return { notModified: false, etag: result.etag, value: result.body };
  }
  const response = await fetch(url, { cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} });
  if (response.status === 304 && etag) return { notModified: true, etag };
  if (!response.ok) throw httpStatusError(label, response.status);
  return { notModified: false, etag: response.headers.get("ETag"), value: await response.json() };
}

export async function fetchBestdoriSongIndex(stored?: StoredBestdoriJson<BestdoriSongIndex>) {
  return revalidateBestdoriJson(`${BESTDORI_ROOT}/api/songs/all.8.json`, "bestdori songs all.8", stored, value => parseBestdoriSongIndex(value));
}

export async function fetchBestdoriBandsAll1(): Promise<BestdoriBandsAll1> {
  const endpoint = "https://bestdori.com/api/bands/all.1.json";
  return parseBestdoriBandsAll1(await requestBestdoriJson<unknown>(endpoint, "bestdori bands all.1"));
}
export async function revalidateBestdoriBandsAll1(stored?: StoredBestdoriJson<BestdoriBandsAll1>) {
  return revalidateBestdoriJson(`${BESTDORI_ROOT}/api/bands/all.1.json`, "bestdori bands all.1", stored, value => parseBestdoriBandsAll1(value));
}

export async function createBestdoriCommunityChartPost(
  input: BestdoriCreateCommunityChartPostPayload,
): Promise<BestdoriCreatePostResponse> {
  const payload = buildBestdoriCommunityChartPostPayload(input);
  validateBestdoriCommunityChartPostRequestPayload(payload);
  return parseBestdoriCreatePostResponse(await requestBestdoriPostJson<unknown>(
    "https://bestdori.com/api/post",
    "bestdori create community chart post",
    payload,
  ));
}

export function buildBestdoriCommunityChartPostPayload(
  input: BestdoriCreateCommunityChartPostPayload,
): Record<string, unknown> {
  if (input.chart === undefined || input.chart === null) {
    throw new Error("post chart is required");
  }
  if (!Array.isArray(input.content) || input.content.length <= 0) {
    throw new Error("post content must be a non-empty array");
  }

  const categoryName =
    trimNonEmptyStringOrNull(input.categoryName) ?? BESTDORI_COMMUNITY_DEFAULT_CATEGORY_NAME;
  const categoryId = trimNonEmptyStringOrNull(input.categoryId) ?? BESTDORI_COMMUNITY_DEFAULT_CATEGORY_ID;
  const title = trimNonEmptyStringOrNull(input.title) ?? "";
  const artists = trimNonEmptyStringOrNull(input.artists) ?? "";
  const diff = normalizeBestdoriPostDiff(
    typeof input.diff === "number" && Number.isFinite(input.diff) ? input.diff : 0,
  );
  const level = normalizeBestdoriPostLevel(
    typeof input.level === "number" && Number.isFinite(input.level) ? input.level : 1,
  );
  const song = input.song ?? {
    type: "custom" as const,
    audio: "",
    cover: "",
  };
  const tags = Array.isArray(input.tags) ? input.tags : [];
  const payload: Record<string, unknown> = {
    categoryName,
    categoryId,
    title,
    artists,
    diff,
    level,
    chart: input.chart,
    content: input.content,
    song,
    tags,
  };

  return payload;
}

/** Public read-only search; transport and host policy stay shared with other Bestdori calls. */
export async function searchBestdoriCommunityCharts(search: string, order: "TIME_DESC" | "TIME_ASC", offset: number):
  Promise<Extract<BestdoriCommunityListResponse, { result: true }>> {
  const raw = await requestBestdoriPostJson<unknown>(
    BESTDORI_ROOT + "/api/post/list", "bestdori community chart search",
    { search, categoryName: "SELF_POST", categoryId: "chart", tags: [], order, limit: 50, offset }, { progress: true });
  const response = parseBestdoriCommunityListResponse(raw, (error, index) =>
    appLog("warn", "bestdori.community-list.invalid-post", { offset, index, path: error.path, message: error.message }));
  if (!response.result) {
    appLog("warn", "bestdori.community-search.failed", { code: response.code });
    throw new UserFacingError("Bestdori 社区搜索失败，请稍后重试。");
  }
  return response;
}

export async function fetchBestdoriCommunityPostDetails(postId: number): Promise<BestdoriPostDetailResponse> {
  const normalizedPostId = normalizeBestdoriPostId(postId);
  const endpoint = `https://bestdori.com/api/post/details?id=${normalizedPostId}`;
  return parseBestdoriPostDetailResponse(await requestBestdoriJson<unknown>(endpoint, "bestdori community post details"));
}

export async function fetchBestdoriCommunityPostTags(
  type: string,
  data = "",
  fuzzy = true,
): Promise<BestdoriPostTagSearchResponse> {
  const normalizedType = trimNonEmptyStringOrNull(type);
  if (!normalizedType) {
    throw new Error("community tag type cannot be empty");
  }
  const endpoint = `https://bestdori.com/api/post/tag?type=${encodeURIComponent(normalizedType)}&data=${encodeURIComponent(data)}&fuzzy=${fuzzy ? "true" : "false"}`;
  return parseBestdoriPostTagSearchResponse(await requestBestdoriJson<unknown>(endpoint, "bestdori community post tag"));
}

export async function fetchBestdoriLlsifMisc(index = BESTDORI_LLSIF_MISC_INDEX): Promise<BestdoriLlsifMisc> {
  const normalizedIndex = normalizeBestdoriNonNegativeInteger(index, "llsif misc index");
  const endpoint = `https://bestdori.com/api/misc/llsif.${normalizedIndex}.json`;
  return parseBestdoriLlsifMisc(await requestBestdoriJson<unknown>(endpoint, "bestdori llsif misc"));
}

export async function resolveBestdoriCommunitySongResourceUrls(
  song: BestdoriPostSong | null | undefined,
): Promise<BestdoriCommunitySongResourceUrls | null> {
  if (!song) {
    return null;
  }
  if (song.type === "custom") {
    return {
      type: "custom",
      songId: null,
      audioUrl: trimNonEmptyStringOrNull(song.audio),
      coverUrl: trimNonEmptyStringOrNull(song.cover),
    };
  }
  const songId = normalizeBestdoriSongId(song.id);
  // The Bestdori front end resolves original exactly as bandori.
  if (song.type === "bandori" || song.type === "original") {
    const songInfo = await fetchBestdoriSongInfo(songId);
    return {
      type: song.type,
      songId,
      audioUrl: buildBestdoriSongAudioUrl(songId, songInfo),
      coverUrl: buildBestdoriSongJacketUrl(songId, songInfo),
    };
  }
  if (song.type === "osu") {
    // The Bestdori front end's osu! sources: the beatmap set's list cover and beatconnect audio.
    const beatmapId = normalizeBestdoriSongId(song.diff);
    return {
      type: "osu",
      songId,
      audioUrl: `https://beatconnect.io/audio/${songId}/${beatmapId}/`,
      coverUrl: `https://assets.ppy.sh/beatmaps/${songId}/covers/list@2x.jpg`,
    };
  }
  const llsifMisc = await fetchBestdoriLlsifMisc();
  const llsifInfo = llsifMisc[String(songId)];
  return {
    type: "llsif",
    songId,
    audioUrl: buildBestdoriLlsifAssetUrl(llsifInfo?.sound_asset),
    coverUrl: buildBestdoriLlsifAssetUrl(llsifInfo?.live_icon_asset),
  };
}


export function resolveBestdoriSongServerName(songInfo: SongResourceInfo): BestdoriSongServerName {
  return BESTDORI_SONG_SERVER_NAME_MAP[resolveBestdoriSongServerIndex(songInfo)];
}

export function buildBestdoriSongAudioLogicalPath(songInfo: SongResourceInfo): string {
  const bgmId = normalizeBestdoriAssetSegment(songInfo.bgmId, "song bgmId");
  return `sound/${bgmId}/${bgmId}.mp3`;
}

export function buildBestdoriSongAudioUrl(_songId: number, songInfo: SongResourceInfo): string {
  const server = resolveBestdoriSongServerName(songInfo);
  const logicalPath = buildBestdoriSongAudioLogicalPath(songInfo);
  const [sound, bgmId, file] = logicalPath.split("/") as [string, string, string];
  return `${BESTDORI_ASSETS_ROOT}/${server}/${sound}/${bgmId}_rip/${file}`;
}

export function buildBestdoriSongJacketLogicalPath(songId: number, songInfo: SongResourceInfo): string {
  const normalizedSongId = normalizeBestdoriSongId(songId);
  const jacketImage = normalizeBestdoriAssetSegment(resolveBestdoriSongJacketImageName(songInfo), "song jacket image", true);
  const jacketFolder = `musicjacket${resolveBestdoriSongJacketFolderIndex(normalizedSongId)}`;
  return `musicjacket/${jacketFolder}/assets-star-forassetbundle-startapp-musicjacket-${jacketFolder}-${jacketImage}-jacket.png`;
}

export function buildBestdoriSongJacketUrl(songId: number, songInfo: SongResourceInfo): string {
  const server = resolveBestdoriSongServerName(songInfo);
  const logicalPath = buildBestdoriSongJacketLogicalPath(songId, songInfo);
  const [root, folder, file] = logicalPath.split("/") as [string, string, string];
  return `${BESTDORI_ASSETS_ROOT}/${server}/${root}/${folder}_rip/${encodeURIComponent(file)}`;
}

export function buildBestdoriSongMovieResources(songInfo: SongResourceInfo): readonly BestdoriSongMovieResource[] {
  return buildMovieResources(resolveBestdoriSongMusicVideos(songInfo), resolveBestdoriSongServerName(songInfo));
}
function buildMovieResources(videos: Record<string, SongResourceInfoVideo>, server: BestdoriSongServerName): readonly BestdoriSongMovieResource[] {
  const resources: BestdoriSongMovieResource[] = [];
  for (const key of Object.keys(videos).sort()) {
    const target = videos[key];
    if (!target || typeof target.assetBundleName !== "string" || target.assetBundleName.trim().length === 0) continue;
    const packageName = normalizeBestdoriAssetSegment(key.endsWith("_hq") ? key : `${key}_hq`, "song movie package");
    const asset = normalizeBestdoriAssetSegment(target.assetBundleName.trim(), "song movie asset");
    const fileName = asset.endsWith("_hq") ? `${asset}.mp4` : `${asset}_hq.mp4`;
    const logicalPath = `movie/mv/${packageName}/${fileName}`;
    resources.push(Object.freeze({
      logicalPath,
      url: `${BESTDORI_ASSETS_ROOT}/${server}/movie/mv/${packageName}_rip/${fileName}`,
      title: resolveMusicVideoTitle(target),
    }));
  }
  return Object.freeze(resources);
}

export async function fetchBestdoriSongResourceUrls(
  songId: number,
  options?: { songInfo?: SongResourceInfo; server?: BestdoriSongServerName },
): Promise<BestdoriSongResourceUrls> {
  const songInfo = options?.songInfo ?? (await fetchBestdoriSongInfo(songId));
  const server = options?.server ?? resolveBestdoriSongServerName(songInfo);
  const fromServer = (url: string) => url.replace(/\/assets\/(jp|cn|tw|en|kr)\//, `/assets/${server}/`);
  const audioUrl = fromServer(buildBestdoriSongAudioUrl(songId, songInfo));
  const audioLogicalPath = buildBestdoriSongAudioLogicalPath(songInfo);
  const jacketUrl = fromServer(buildBestdoriSongJacketUrl(songId, songInfo));
  const jacketLogicalPath = buildBestdoriSongJacketLogicalPath(songId, songInfo);
  const movies = buildBestdoriSongMovieResources(songInfo).map(movie => ({ ...movie, url: fromServer(movie.url) }));
  const selectedKey = resolveOriginalMusicVideoKey(songInfo);
  const selectedMovie = selectedKey === null ? null
    : buildMovieResources({ [selectedKey]: resolveBestdoriSongMusicVideos(songInfo)[selectedKey]! }, resolveBestdoriSongServerName(songInfo))
      .map(movie => ({ ...movie, url: fromServer(movie.url) }))[0] ?? null;
  return {
    server,
    audioUrl,
    audioLogicalPath,
    jacketUrl,
    jacketLogicalPath,
    mvUrl: selectedMovie?.url ?? null,
    mvLogicalPath: selectedMovie?.logicalPath ?? null,
    movies,
  };
}

export async function fetchBestdoriOfficialChartImportPayload(
  chartId: number,
  difficulty: BestdoriOfficialChartDifficulty,
  snapshot?: { songInfo: SongResourceInfo; bands: BestdoriBandsAll1; server?: BestdoriSongServerName },
): Promise<BestdoriOfficialChartImportPayload> {
  const normalizedChartId = normalizeBestdoriSongId(chartId);
  const normalizedDifficulty = normalizeBestdoriOfficialChartDifficulty(difficulty);
  let songInfo: SongResourceInfo;
  try {
    songInfo = snapshot?.songInfo ?? await fetchBestdoriSongInfo(normalizedChartId);
  } catch (error) {
    throw wrappedFailure("获取歌曲信息失败", error, "bestdori.official-chart.song-info-failed");
  }

  const server = snapshot?.server ?? resolveBestdoriSongServerName(songInfo);
  let scores: Awaited<ReturnType<typeof fetchBestdoriOfficialBms>>;
  try {
    scores = await fetchBestdoriOfficialBms(normalizedChartId, normalizedDifficulty, songInfo, server);
  } catch (error) {
    throw wrappedFailure("获取官方谱面失败", error, "bestdori.official-chart.bms-failed");
  }

  let bands: BestdoriBandsAll1;
  try {
    bands = snapshot?.bands ?? await fetchBestdoriBandsAll1();
  } catch (error) {
    throw wrappedFailure("获取乐队信息失败", error, "bestdori.official-chart.bands-failed");
  }

  const resources = await fetchBestdoriSongResourceUrls(normalizedChartId, { songInfo, server });
  const metadataDifficulty = BESTDORI_CHART_DIFFICULTY_TO_METADATA[normalizedDifficulty];
  return {
    chartId: normalizedChartId,
    difficulty: normalizedDifficulty,
    ...scores,
    songInfo,
    bands,
    resources,
    metadata: {
      isFullLength: "musicDataType" in songInfo ? songInfo.musicDataType === "full" : null,
      title: resolveBestdoriSongTitle(songInfo),
      artist: resolveBestdoriBandArtist(songInfo, bands),
      charter: BESTDORI_OFFICIAL_CHART_TEAM,
      difficulty: metadataDifficulty,
      difficultyLevel: resolveBestdoriSongDifficultyLevel(songInfo, normalizedDifficulty),
      offsetMs: 0,
      mvOffsetMs: resolveBestdoriSongMvOffsetMs(songInfo),
    },
    audioFileName: resolveBestdoriSongAudioFileName(normalizedChartId, songInfo),
  };
}

/** Test-server URLs use the server root (including /test), as in its Sonolus resources. */
export function resolveTestServerResourceUrl(value: string): string {
  const url = new URL(/^https?:\/\//i.test(value) ? value : `${SONOLUS_TEST_SERVER_ROOT}/${value.replace(/^\/+/, "")}`);
  if (url.protocol !== "https:" || !["sonolus.ayachan.fun", "chengdu.sov8.cn", "notgarupa.sov8.cn"].includes(url.hostname))
    throw new UserFacingError("测试服音频或封面来源不受支持，无法加载。");
  return url.href;
}
/** A missing or expired level is HTTP 404; the level page is a Sonolus ServerItemDetails<LevelItem>. */
export async function fetchTestServerChart(id: string): Promise<{chart: unknown[]; item: SonolusLevelItem}> {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new UserFacingError("测试服谱面 ID 无效。");
  const endpoint = `${SONOLUS_TEST_LEVELS_ENDPOINT}/${encodeURIComponent(id)}`;
  const detail = parseSonolusItemDetails(await requestBestdoriJson<unknown>(endpoint, "test server level", {hostScope:"sonolus"}),
    parseSonolusLevelItem);
  const chart = await requestBestdoriJson<unknown>(`${endpoint}/bdv2.json`, "test server chart", {hostScope:"sonolus"});
  if (!Array.isArray(chart)) throw new UserFacingError("测试服返回的谱面数据无效。");
  return {chart, item:detail.item};
}
/**
 * One page of Ayachan levels. The first page leads with an announcement level whose name is not
 * a chart id (“置顶公告#”); it is a complete LevelItem, and the selection skips it.
 */
export async function fetchAyachanLevelList(page: number, id: string): Promise<{ pageCount: number; items: SonolusLevelItem[] }> {
  const query = new URLSearchParams({ page: String(page) });
  if (id.trim()) query.set("keywords", id.trim());
  return parseSonolusItemList(await requestBestdoriJson<unknown>(
    `${SONOLUS_TEST_LEVELS_ENDPOINT}/list?${query}`, "Ayachan level list", { hostScope: "sonolus" }), parseSonolusLevelItem);
}
export async function fetchTestServerMedia(url: string): Promise<Uint8Array> {
  const cached = prefetched(resolveTestServerResourceUrl(url));
  if (cached !== undefined) return Uint8Array.from(cached);
  return requestBestdoriBinary(resolveTestServerResourceUrl(url), "test server media", {hostScope:"sonolus"});
}
