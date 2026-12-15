import { officialMusicSession } from "./officialMusicSession";
import { mergeOfficialMusic, type OfficialMasterSources, type MasterServer } from "./mergeOfficialMusic";
import { fetchOfficialSourceMedia, OFFICIAL_SERVER_ORDER, isOfficialServer, availableOfficialMedia, OFFICIAL_SERVER_INDEX, type OfficialSourceMedia } from "./officialMusicSources";
import { fetchBestdoriSongIndex, revalidateBestdoriBandsAll1, fetchBestdoriFileBlob, buildBestdoriSongJacketUrl, type StoredBestdoriJson,
  type BestdoriBandsAll1, type BestdoriPerServerValue, type BestdoriSongCommon, type BestdoriSongDifficultyIndex,
  type BestdoriSongIndex, type BestdoriSongServerName } from "./bestdori/api";
import { refreshOfficialMaster, validateOfficialMaster, validateOfficialMasterRelations, type OfficialMasterSnapshot, type MasterSong,
  type MasterDifficulty, type MasterVideo } from "./officialMusicMaster";
import { parseBestdoriBandsAll1, parseBestdoriSongCommon, parseBestdoriSongIndex, parsePerServer } from "./bestdori/songParsing";
import { checkOfficialMasterRow } from "./officialMasterShape";
import { limitedSkinsFromMasters } from "./officialLimitedSkins";
import { setOfficialLimitedSkins } from "../simulator/public/settings";
import { ResponseShapeError, arrayOf, finite, idKey, integer, nullable, oneOf, optional, record, recordOf, string, type Reader } from "./responseShape";
import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import type { ResourceCatalogProvider } from "../resources/backend";
import { createResourceRef, resourceAccepted, resourceRejected, type NetworkResourceDescriptor,
  type ResourceResult } from "../resources/contracts";
import { appLog, startOperation } from "../logging/applicationLogger";
import { inBackgroundNetwork } from "./bestdori/transport";
import { detectUserMediaType } from "../resources/userMediaFormat";
import { isNetworkUnreachable, networkFailureKind, withCommonCause } from "./downloadError";
import { UserFacingError, describeFailure, userFacingReason } from "./userFacingError";

export const OFFICIAL_DIFFICULTIES = ["EASY", "NORMAL", "HARD", "EXPERT", "SPECIAL"] as const;
export type OfficialDifficulty = typeof OFFICIAL_DIFFICULTIES[number];
/**
 * A library song: Bestdori's index fields (texts per server, length, notes, bpm) with the
 * master's song, difficulty and MV rows. Master timestamps become per-server strings, set on the
 * server the row came from.
 */
export interface OfficialSongInfo extends BestdoriSongCommon {
  bgmId: string; bgmFile: string; seq: number; musicDataType: string; howToGet: BestdoriPerServerValue<string>;
  difficulty: Partial<Record<BestdoriSongDifficultyIndex, Omit<MasterDifficulty, "publishedAt"> & { publishedAt: BestdoriPerServerValue<string> }>>;
  musicVideos: Record<string, Omit<MasterVideo, "startAt" | "endAt"> & { startAt: BestdoriPerServerValue<string>; endAt: BestdoriPerServerValue<string> }>;
}
export interface OfficialSong {
  id: number; server: MasterServer; info: OfficialSongInfo; title: string; artist: string; available: readonly OfficialDifficulty[];
  jacketSlot: string; previewSlot: string | null;
  master: MasterSong; hasMv: boolean; has3d: boolean; specialNotes: readonly OfficialDifficulty[];
}
export interface LibraryMetadata {
  masters?: OfficialMasterSources; songServers?: Record<string, MasterServer>; difficultyServers?: Record<string, MasterServer>;
  version: 2; official: OfficialMasterSnapshot; index: BestdoriSongIndex; songs: Record<string, OfficialSongInfo>;
  /** ETag of index (songs/all.8) and Bestdori's own bands/all.1 with its ETag; bands holds them merged with the masters. */
  indexEtag?: string | null; bandsSource?: StoredBestdoriJson<BestdoriBandsAll1>;
  bands: BestdoriBandsAll1; previewUrls: Record<string, string>; jacketUrls?: Record<string, string>; capturedAt: number; sourceMedia?: OfficialSourceMedia;
}
export interface OfficialLibrary {
  songs: readonly OfficialSong[]; metadata: LibraryMetadata | null;
  /** Each jacket and preview slot's sources, in preference order: downloaded when first read (readOfficialMedia). */
  media: ReadonlyMap<string, readonly NetworkResourceDescriptor[]>;
  failedServers?: readonly MasterServer[];
  error: string; mediaFailures: readonly string[];
  /** Whether `error` is the network or a server not being reached. */
  unreachable?: boolean;
}
const owner = "official-music";
/** The library's failure as the user reads it when the error carries no reason written for the user. */
const OFFICIAL_LIBRARY_UNAVAILABLE = "官方曲库暂时无法加载，请检查网络或稍后重试。";
/**
 * The stored library, read with its full model. Older stores lack masters, songServers,
 * difficultyServers, jacketUrls or sourceMedia; those are earlier formats, not damage. Anything
 * else that does not fit makes the store invalid, and startup downloads the library again.
 */
export function parseLibraryMetadata(value: unknown): LibraryMetadata {
  const stored = record(value, "catalog");
  if (stored.version !== 2) throw new ResponseShapeError("catalog.version", "2");
  const servers = (v: unknown, p: string) => recordOf(v, p, (item, itemPath) => oneOf(item, itemPath, OFFICIAL_SERVER_ORDER));
  // A server's own snapshot is checked against that server's schema; the merged official one is not
  // a single server's master, so only its relations are checked (its rows were checked per server).
  const snapshot = (validate: (master: OfficialMasterSnapshot["master"]) => void): Reader<OfficialMasterSnapshot> => (v, p) => {
    const item = record(v, p);
    const master = item.master as OfficialMasterSnapshot["master"];
    validate(master);
    return { clientVersion: string(item.clientVersion, `${p}.clientVersion`), dataVersion: string(item.dataVersion, `${p}.dataVersion`),
      masterDataVersion: string(item.masterDataVersion, `${p}.masterDataVersion`), master,
      schema: optional(item.schema, `${p}.schema`, string) };
  };
  const location = (v: unknown, p: string) => {
    const item = record(v, p);
    return { server: oneOf(item.server, `${p}.server`, ["jp", "en", "tw", "cn", "kr"]),
      url: string(item.url, `${p}.url`), logicalPath: string(item.logicalPath, `${p}.logicalPath`) };
  };
  const locations = (v: unknown, p: string) => recordOf(v, p, (list, listPath) => arrayOf(list, listPath, location));
  const urls = (v: unknown, p: string) => recordOf(v, p, string);
  const text = (v: unknown, p: string) => parsePerServer(v, p, string);
  const song: Reader<OfficialSongInfo> = (v, p) => {
    const item = record(v, p);
    return {
      ...parseBestdoriSongCommon(item, p),
      bgmId: string(item.bgmId, `${p}.bgmId`), bgmFile: string(item.bgmFile, `${p}.bgmFile`), seq: integer(item.seq, `${p}.seq`),
      musicDataType: string(item.musicDataType, `${p}.musicDataType`), howToGet: text(item.howToGet, `${p}.howToGet`),
      difficulty: recordOf(item.difficulty, `${p}.difficulty`, (row, rowPath) => {
        const { publishedAt, ...master } = record(row, rowPath);
        checkOfficialMasterRow(master, "jp", "MasterMusicDifficultyGetResponse", rowPath);
        return { ...master as Omit<MasterDifficulty, "publishedAt">, musicId: integer(master.musicId, `${rowPath}.musicId`),
          difficulty: string(master.difficulty, `${rowPath}.difficulty`), playLevel: integer(master.playLevel, `${rowPath}.playLevel`),
          publishedAt: text(publishedAt, `${rowPath}.publishedAt`) };
      }, (key, keyPath) => oneOf(key, keyPath, ["0", "1", "2", "3", "4"])),
      musicVideos: recordOf(item.musicVideos, `${p}.musicVideos`, (row, rowPath) => {
        const { startAt, endAt, ...master } = record(row, rowPath);
        checkOfficialMasterRow(master, "jp", "MasterMusicVideo", rowPath);
        return { ...master as Omit<MasterVideo, "startAt" | "endAt">, musicId: integer(master.musicId, `${rowPath}.musicId`),
          assetBundleName: string(master.assetBundleName, `${rowPath}.assetBundleName`),
          startAt: text(startAt, `${rowPath}.startAt`), endAt: text(endAt, `${rowPath}.endAt`) };
      }),
    };
  };
  return {
    version: 2,
    masters: optional(stored.masters, "catalog.masters", (v, p) => {
      const result: OfficialMasterSources = {};
      for (const [server, item] of Object.entries(record(v, p))) {
        const key = oneOf(server, `${p} 的键`, OFFICIAL_SERVER_ORDER);
        result[key] = snapshot(master => validateOfficialMaster(master, key))(item, `${p}.${server}`);
      }
      return result;
    }),
    songServers: optional(stored.songServers, "catalog.songServers", servers),
    difficultyServers: optional(stored.difficultyServers, "catalog.difficultyServers", servers),
    official: snapshot(validateOfficialMasterRelations)(stored.official, "catalog.official"),
    index: parseBestdoriSongIndex(stored.index, "catalog.index"),
    songs: recordOf(stored.songs, "catalog.songs", song, idKey),
    bands: parseBestdoriBandsAll1(stored.bands, "catalog.bands"),
    previewUrls: urls(stored.previewUrls, "catalog.previewUrls"),
    jacketUrls: optional(stored.jacketUrls, "catalog.jacketUrls", urls),
    capturedAt: finite(stored.capturedAt, "catalog.capturedAt"),
    indexEtag: optional(stored.indexEtag, "catalog.indexEtag", (v, p) => nullable(v, p, string)),
    bandsSource: optional(stored.bandsSource, "catalog.bandsSource", (v, p) => {
      const source = record(v, p);
      return { etag: nullable(source.etag, `${p}.etag`, string), value: parseBestdoriBandsAll1(source.value, `${p}.value`) };
    }),
    sourceMedia: optional(stored.sourceMedia, "catalog.sourceMedia", (v, p) => {
      const media = record(v, p);
      return { jackets: locations(media.jackets, `${p}.jackets`), previews: locations(media.previews, `${p}.previews`),
        audio: locations(media.audio, `${p}.audio`), failures: optional(media.failures, `${p}.failures`, (f, fp) => arrayOf(f, fp, string)),
        folders: optional(media.folders, `${p}.folders`, urls), infoEtags: optional(media.infoEtags, `${p}.infoEtags`, urls) };
    }),
  };
}
function cachedSourceMedia(metadata: LibraryMetadata | undefined): OfficialSourceMedia | undefined {
  if (!metadata || metadata.sourceMedia) return metadata?.sourceMedia;
  const result: OfficialSourceMedia = { jackets: {}, previews: {}, audio: {} };
  for (const [family, urls] of [["jackets", metadata.jacketUrls], ["previews", metadata.previewUrls]] as const) {
    for (const [name, url] of Object.entries(urls ?? {})) {
      const match = new URL(url).pathname.match(/^\/assets\/(jp|cn|tw|en)\/(.+)$/);
      if (match && isOfficialServer(match[1]!)) result[family][name] = [{ server: match[1], logicalPath: match[2]!, url }];
    }
  }
  return result;
}
function accepted<T>(result: ResourceResult<T>): T {
  // The failure goes with the error: what kind of failure it was outlives the rewording. Its reason written for the
  // user, if it has one, is the error's.
  if (result.status === "rejected") {
    const { failure } = result;
    throw Object.assign(failure.userMessage !== undefined ? new UserFacingError(failure.userMessage)
      : new Error(`${failure.capability}: ${failure.boundary}`), { failure });
  }
  return result.value;
}
function descriptor(path: string, url: string, kind: "json" | "image" | "audio", server: BestdoriSongServerName = "jp"): NetworkResourceDescriptor {
  return { ref: accepted(createResourceRef(`${owner}/${server}/${path}`)), origin: "network", kind, title: path,
    availability: "remote-only", files: null, catalogObservedAt: null,
    logicalPlacement: { provider: owner, server, canonicalPath: path, identityClass: "provider-package" },
    source: { provider: owner, server, family: "official-selection", nativeId: path,
      manifestUrl: null, assetBaseUrl: url } };
}
export function officialText(values: readonly (string | null)[] | undefined): string {
  return values?.[3]?.trim() || OFFICIAL_SERVER_ORDER.map(server => values?.[OFFICIAL_SERVER_INDEX[server]]?.trim()).find(Boolean) || "";
}
export function officialAvailable(info: OfficialSongInfo, now: number): OfficialDifficulty[] {
  return OFFICIAL_DIFFICULTIES.filter((_, index) => {
    const data = info.difficulty?.[String(index) as keyof typeof info.difficulty];
    const date = data?.publishedAt;
    return !!data && (!date || OFFICIAL_SERVER_ORDER.some(server => { const value = date[OFFICIAL_SERVER_INDEX[server]]; return value != null && Number(value) <= now; }));
  });
}
export function officialPublished(info: OfficialSongInfo, now: number): boolean {
  return OFFICIAL_SERVER_ORDER.some(server => {
    const index = OFFICIAL_SERVER_INDEX[server], start = info.publishedAt?.[index];
    return start != null && includedInOfficialLibrary(Number(start), info.closedAt?.[index] == null ? undefined : Number(info.closedAt[index]), info.musicDataType, now);
  });
}
function includedInOfficialLibrary(start: number, end: number | undefined, type: string | undefined, now: number): boolean {
  // Editor archive access: retain released event scores under their own music IDs.
  // This does not reopen the original event or expose unpublished songs/difficulties.
  return start <= now && (type === "collabo_original" || !end || end > now);
}

export type OfficialLibraryState = "idle" | "cached" | "loading" | "ready" | "error";
const EMPTY_OFFICIAL_LIBRARY: OfficialLibrary = Object.freeze({
  songs: Object.freeze([]),
  metadata: null,
  media: new Map(),
  error: "",
  mediaFailures: Object.freeze([]),
});
/** Shared library snapshot; restored from local cache at startup and fetched on demand. */
let library: OfficialLibrary = EMPTY_OFFICIAL_LIBRARY;
let libraryState: OfficialLibraryState = "idle";
let pending: Promise<OfficialLibrary> | undefined;
let revalidating: Promise<void> | undefined;
/** Background revalidation of the cache restored at startup; started once the application is entered. */
let cachedRevalidate: (() => Promise<void>) | undefined;
const libraryListeners = new Set<() => void>();
function emitLibraryChanged() {
  for (const listener of libraryListeners) listener();
}
export function subscribeOfficialMusicLibrary(listener: () => void): () => void {
  libraryListeners.add(listener);
  return () => { libraryListeners.delete(listener); };
}
export function getOfficialMusicLibraryState(): OfficialLibraryState {
  return libraryState;
}
/** Whether a background revalidation is in flight; its result may still replace the library. */
export function isOfficialMusicLibraryRevalidating(): boolean {
  return revalidating !== undefined;
}
/** Runs one background revalidation at a time; subscribers hear when it starts and ends. */
function trackRevalidation(task: () => Promise<void>): void {
  if (revalidating) return;
  const run: Promise<void> = task().catch(error => {
    appLog("warn", "official.background-refresh-failed", { error });
  }).finally(() => {
    if (revalidating === run) { revalidating = undefined; emitLibraryChanged(); }
  });
  revalidating = run;
  emitLibraryChanged();
}
/**
 * Whether the original master marks a song full-length (musicDataType "full"), from the loaded
 * merged master; null when the library is not loaded or the master has no such song.
 */
export function officialSongIsFullLength(musicId: number): boolean | null {
  const song = library.metadata?.official.master.masterMusicList.entries.find(row => row.musicId === musicId);
  return song ? song.musicDataType === "full" : null;
}
/**
 * The jp master fetched alone, for full-length checks made before the library has ever loaded (one per run; a
 * failed fetch is dropped so the next check tries again).
 */
let standaloneMaster: Promise<OfficialMasterSnapshot | undefined> | undefined;
function fetchStandaloneMaster(): Promise<OfficialMasterSnapshot | undefined> {
  // Marked background on its own requests only (a global background window would also hide the user's downloads).
  standaloneMaster ??= refreshOfficialMaster(undefined, "jp", { background: true }).catch((error: unknown) => {
    appLog("warn", "official.standalone-master-failed", { error });
    standaloneMaster = undefined;
    return undefined;
  });
  return standaloneMaster;
}
/**
 * Starts fetching the jp master alone in the background when no library is cached (a fresh install), so a
 * community post imported soon after can still be told full-length. Returns whether it started.
 */
export function prefetchStandaloneOfficialMaster(): boolean {
  if (library.metadata || libraryState !== "idle" || standaloneMaster) return false;
  appLog("info", "official.standalone-master-prefetch", {});
  void fetchStandaloneMaster();
  return true;
}
/**
 * officialSongIsFullLength, also when the library has never loaded (a fresh install that goes straight to a
 * community post): then the jp master fetched alone (started at startup) is waited for until it arrives or fails.
 * No time limit of its own: a slow phone took up to 175 s, and the request already fails after 15 s without a
 * connection or 60 s without data. null when it still cannot be told.
 */
export async function resolveOfficialSongFullLength(musicId: number): Promise<boolean | null> {
  const known = officialSongIsFullLength(musicId);
  if (known !== null || library.metadata) return known;
  const snapshot = await fetchStandaloneMaster();
  const song = snapshot?.master.masterMusicList.entries.find(row => row.musicId === musicId);
  return song ? song.musicDataType === "full" : officialSongIsFullLength(musicId);
}
let mediaManager: ApplicationResourceManager | undefined;
const mediaReads = new Map<string, Promise<Uint8Array>>();
/**
 * A jacket's or preview's bytes (its slot in OfficialSong), downloaded on first use: its sources are tried in order
 * and the first that installs is kept, so a later read (this run or the next) is local. Reads of one slot share one
 * download.
 */
export function readOfficialMedia(slot: string): Promise<Uint8Array> {
  const candidates = getOfficialMusicLibrary().media.get(slot);
  const manager = mediaManager;
  if (!candidates?.length || !manager) {
    appLog("warn", "official.media-unlisted", { slot, manager: !!manager });
    return Promise.reject(new UserFacingError(`暂未找到该歌曲的官方${slot.startsWith("preview.") ? "试听" : "封面"}。`));
  }
  let pending = mediaReads.get(slot);
  if (!pending) {
    pending = (async () => {
      const attempts: string[] = [], failures: unknown[] = [];
      for (const resource of candidates) {
        try {
          accepted(manager.registerNetworkResource(resource));
          accepted(await manager.ensureAvailable(resource.ref));
          const receipt = accepted(await manager.createSnapshotFromRefs({ [slot]: resource.ref }));
          const lease = accepted(await manager.acquireSnapshot(receipt.snapshotId));
          try { return await lease.readBytes(slot, "payload"); }
          finally { await lease.release(); }
        } catch (failure) {
          attempts.push(`${resource.source.server}: ${failure instanceof Error ? failure.message : String(failure)}`);
          failures.push(failure);
        }
      }
      appLog("warn", "official.media-unavailable", { slot, attempts });
      // The same reason from several servers is named once; the log above keeps which server gave which.
      const reasons = [...new Set(failures.flatMap(failure => {
        const reason = userFacingReason(failure);
        return reason === null ? [] : [reason.replace(/。$/, "")];
      }))];
      throw withCommonCause(new UserFacingError(reasons.length ? `官方资源下载失败：${reasons.join("；")}。` : "官方资源下载失败。"), failures);
    })().finally(() => mediaReads.delete(slot));
    mediaReads.set(slot, pending);
  }
  return pending;
}
export function getOfficialMusicLibrary(): OfficialLibrary {
  return library;
}
/** Pure local-cache restore for startup: zero network requests. */
export async function restoreCachedOfficialMusic(
  manager: ApplicationResourceManager,
  progress: (ratio: number) => void = () => {},
): Promise<OfficialLibrary> {
  mediaManager = manager;
  try {
    const { library: cached, revalidate } = await initialize(manager, progress, { cacheOnly: true });
    library = cached;
    cachedRevalidate = revalidate;
    libraryState = cached.metadata ? "cached" : "idle";
    emitLibraryChanged();
    return cached;
  } catch (error) {
    appLog("warn", "official.cache-restore-failed", { error });
    library = EMPTY_OFFICIAL_LIBRARY;
    libraryState = "idle";
    progress(1);
    emitLibraryChanged();
    return library;
  }
}
/**
 * Revalidates the cached library without blocking; offline it only logs. Returns false when there is no cached
 * library to revalidate (nothing was restored, or it already ran).
 */
export function refreshCachedOfficialMusicInBackground(): boolean {
  const run = cachedRevalidate;
  if (!run || libraryState !== "cached") return false;
  cachedRevalidate = undefined;
  trackRevalidation(run);
  return true;
}
/** Ensure the official library is loaded (or revalidate a cached snapshot silently in background). */
export function ensureOfficialMusicLibrary(
  manager: ApplicationResourceManager,
  options: { readonly progress?: (ratio: number) => void } = {},
): Promise<OfficialLibrary> {
  const progress = options.progress ?? (() => {});
  if (pending) return pending;
  if (libraryState === "ready") return Promise.resolve(library);
  if (libraryState === "cached" && library.metadata !== null) {
    if (!revalidating && !refreshCachedOfficialMusicInBackground()) {
      trackRevalidation(() => initialize(manager, () => {}).then(({ revalidate }) => revalidate?.()));
    }
    return Promise.resolve(library);
  }
  libraryState = "loading";
  emitLibraryChanged();
  const run = initialize(manager, progress).catch((error): Initialized => {
    appLog("error", "official.startup-failed", { error });
    return { library: { songs: [], metadata: null, media: new Map(), error: userFacingReason(error) ?? OFFICIAL_LIBRARY_UNAVAILABLE, mediaFailures: [],
      unreachable: isNetworkUnreachable(error) } };
  }).then(async ({ library: result, revalidate }) => {
    library = result;
    libraryState = revalidate ? "cached" : loadedState(result);
    emitLibraryChanged();
    if (revalidate) trackRevalidation(revalidate);
    return result;
  }).finally(() => {
    if (pending === run) pending = undefined;
  });
  pending = run;
  return run;
}
/** The startup library, and for a cached one the background revalidation that may replace it. */
interface Initialized { library: OfficialLibrary; revalidate?: () => Promise<void> }
function loadedState(result: OfficialLibrary): OfficialLibraryState {
  if (!result.songs.length && result.error) return "error";
  return result.error || result.metadata?.sourceMedia?.failures?.length ? "cached" : "ready";
}

async function initialize(
  manager: ApplicationResourceManager,
  progress: (ratio: number) => void,
  options: { readonly cacheOnly?: boolean } = {},
): Promise<Initialized> {
  let previous = !options.cacheOnly && manager === mediaManager ? library.metadata ?? undefined : undefined;
  const storedMaster = (server: MasterServer) => previous?.masters?.[server]
    ?? (server === "jp" && !previous?.masters ? previous?.official : undefined);
  const metadataDescriptor = descriptor("catalog-v3", "https://api.garupa.jp/api/application", "json");
  const provider: ResourceCatalogProvider = {
    provider: owner,
    refresh: async () => resourceRejected("catalog-unavailable", "official.startup-only", "Official metadata refresh is owned by startup."),
    validatePackageFiles: (_, paths) => paths.length === 1 && paths[0] === "payload"
      ? resourceAccepted(undefined) : resourceRejected("invalid-resource-request", "official.incomplete-cache", "Expected one payload."),
    install: async resource => {
      let mediaScan: Promise<OfficialSourceMedia> | undefined;
      const failedServers: MasterServer[] = [];
      try {
        let bytes: Uint8Array, mediaType: string;
        if (resource.ref.id === metadataDescriptor.ref.id) {
          // The library's progress (the startup download screen) moves as each of these downloads ends: the masters
          // take minutes on a slow link, and nothing else reports meanwhile.
          const servers = OFFICIAL_SERVER_ORDER.filter(server => !session.masters[server]);
          const scan = !session.media || !!session.media.failures?.length;
          const downloads = servers.length + Number(!session.index) + Number(!session.bands) + Number(scan);
          let downloaded = 0;
          const counted = <T,>(task: Promise<T>): Promise<T> => task.finally(() => progress(0.9 * ++downloaded / downloads));

          // Start independent requests before awaiting any result. Only a server's own version
          // negotiation must precede downloading its master.
          const masterRequests = Promise.allSettled(servers.map(server => {
            const stored = storedMaster(server);
            const prefetched = server === "jp" && !stored ? standaloneMaster : undefined;
            if (!prefetched) return counted(refreshOfficialMaster(stored, server));
            standaloneMaster = undefined;
            return counted(prefetched.then(value => {
              if (!value) throw new UserFacingError(OFFICIAL_LIBRARY_UNAVAILABLE);
              return value;
            }));
          }));
          mediaScan = scan ? counted(fetchOfficialSourceMedia(session.media ?? cachedSourceMedia(previous), !!session.media))
            : Promise.resolve(session.media!);
          const shared = Promise.allSettled([
            session.index ?? counted(fetchBestdoriSongIndex(previous?.indexEtag ? { etag: previous.indexEtag, value: previous.index } : undefined)),
            session.bands ?? counted(revalidateBestdoriBandsAll1(previous?.bandsSource)),
            mediaScan,
          ] as const);
          const [results, [indexResult, bandsResult, mediaResult]] = await Promise.all([masterRequests, shared]);
          const failures: unknown[] = [];
          const masters: OfficialMasterSources = { ...session.masters };
          for (const [i, result] of results.entries()) {
            const server = servers[i]!;
            if (result.status === "fulfilled") {
              masters[server] = session.masters[server] = result.value;
              continue;
            }
            const stored = storedMaster(server);
            if (stored) masters[server] = stored;
            failedServers.push(server);
            failures.push(result.reason);
            appLog("warn", "official.master-unavailable", { server, cached: !!stored, error: result.reason });
          }
          if (indexResult.status === "fulfilled") session.index = indexResult.value;
          if (bandsResult.status === "fulfilled") session.bands = bandsResult.value;
          if (mediaResult.status === "fulfilled") session.media = mediaResult.value;
          const base = OFFICIAL_SERVER_ORDER.map(server => masters[server]).find(snapshot => snapshot !== undefined);
          if (!base) {
            appLog("error", "official.master-none", { failures });
            throw withCommonCause(new UserFacingError(OFFICIAL_LIBRARY_UNAVAILABLE), failures);
          }
          if (indexResult.status === "rejected") throw indexResult.reason;
          if (bandsResult.status === "rejected") throw bandsResult.reason;
          if (mediaResult.status === "rejected") throw mediaResult.reason;
          const indexSource = indexResult.value, bandsSource = bandsResult.value, sourceMedia = mediaResult.value;
          appLog("info", "official.bestdori-revalidated", { failedServers,
            indexNotModified: indexSource.notModified, bandsNotModified: bandsSource.notModified });
          const index = indexSource.value, bands = structuredClone(bandsSource.value);
          const { cn } = masters;
          const refreshFailure = failures.map((failure, i) =>
            describeFailure(`${failedServers[i]} 主表下载失败`, failure, "line")).join("；");
          const capturedAt = Date.now();
          const merged = mergeOfficialMusic(masters, capturedAt);
          const official = { ...base, master: merged.master };
          const cnSongs = new Map((cn?.master.masterMusicList.entries ?? []).map(song => [song.musicId, song]));
          if (!index || !bands) throw new Error("官方曲库响应格式无效");
          const songs: Record<string, OfficialSongInfo> = {};
          const localize = (value: string | undefined, values?: BestdoriPerServerValue<string>, server: MasterServer = "jp"): BestdoriPerServerValue<string> => {
            const result: BestdoriPerServerValue<string> = [values?.[0] ?? null, values?.[1] ?? null, values?.[2] ?? null, values?.[3] ?? null, values?.[4] ?? null];
            if (value !== undefined) result[OFFICIAL_SERVER_INDEX[server]] = value;
            return result;
          };
          for (const band of Object.values(official.master.masterBandMap.entries)) {
            let names = bands[String(band.bandId)]?.bandName;
            for (const server of OFFICIAL_SERVER_ORDER) names = localize(masters[server]?.master.masterBandMap.entries[String(band.bandId)]?.bandName, names, server);
            bands[String(band.bandId)] = { ...bands[String(band.bandId)], bandName: names! };
          }
          const difficulties = new Map<number, typeof official.master.masterMusicDifficultyList.entries>();
          for (const row of official.master.masterMusicDifficultyList.entries) {
            const list = difficulties.get(row.musicId) ?? []; list.push(row); difficulties.set(row.musicId, list);
          }
          for (const row of official.master.masterMusicList.entries) {
            if (!includedInOfficialLibrary(row.publishedAt, row.closedAt, row.musicDataType, capturedAt)) continue;
            const id = String(row.musicId), extra = index[id];
            const server = merged.songServers[id]!;
            const chinese = cnSongs.get(row.musicId);
            const text = (key: "musicTitle" | "ruby" | "phonetic" | "lyricist" | "composer" | "arranger" | "howToGet") => {
              // The Bestdori index has no howToGet; only the master's is available.
              const values = localize(row[key], key === "howToGet" ? undefined : extra?.[key], server);
              return chinese?.[key] ? localize(chinese[key], values, "cn") : values;
            };
            const difficulty: OfficialSongInfo["difficulty"] = {};
            for (const diff of difficulties.get(row.musicId) ?? []) {
              const key = String(OFFICIAL_DIFFICULTIES.indexOf(diff.difficulty.toUpperCase() as OfficialDifficulty)) as keyof typeof difficulty;
              difficulty[key] = { ...diff,
                publishedAt: localize(String(diff.publishedAt ?? 0), undefined, merged.difficultyServers[`${row.musicId}:${diff.difficulty}`]!) };
            }
            const videos: OfficialSongInfo["musicVideos"] = {};
            for (const video of (official.master.masterMusicVideoListMap.entries[id]?.entries ?? [])) {
              if (!inPeriod(video.startAt, video.endAt, capturedAt)) continue;
              videos[video.assetBundleName] = { ...video, startAt: localize(String(video.startAt ?? 0), undefined, server), endAt: localize(String(video.endAt ?? 0), undefined, server) };
            }
            songs[id] = { bgmId: row.bgmId, bgmFile: row.bgmFile, bandId: row.bandId,
              tag: row.tag, musicDataType: row.musicDataType, seq: row.seq,
              jacketImage: (official.master.masterMusicJacketMap.entries[id]?.entries ?? [])
                .filter(jacket => inPeriod(jacket.startAt, jacket.endAt, capturedAt)).sort((a, b) => a.seq - b.seq).map(jacket => jacket.jacketImage),
              musicTitle: text("musicTitle"), ruby: text("ruby"),
              phonetic: text("phonetic"), lyricist: text("lyricist"),
              composer: text("composer"), arranger: text("arranger"),
              howToGet: text("howToGet"), publishedAt: localize(String(row.publishedAt), undefined, server),
              closedAt: localize(row.closedAt ? String(row.closedAt) : undefined, undefined, server),
              difficulty, musicVideos: videos,
              length: extra?.length ?? 0, notes: extra?.notes ?? {}, bpm: extra?.bpm ?? {} };
          }
          if (!Object.keys(songs).length) throw new Error("官方主表未返回可用于当前列表的歌曲");
          progress(0.9);
          const previewUrls = Object.fromEntries(Object.entries(sourceMedia.previews).map(([key, values]) => [key, values[0]!.url]));
          const jacketUrls = Object.fromEntries(Object.entries(sourceMedia.jackets).map(([key, values]) => [key, values[0]!.url]));
          const metadata: LibraryMetadata = { version: 2, official, masters, indexEtag: indexSource.etag,
            bandsSource: { etag: bandsSource.etag, value: bandsSource.value }, songServers: merged.songServers, difficultyServers: merged.difficultyServers, index, songs, bands, previewUrls, jacketUrls, sourceMedia, capturedAt };
          bytes = new TextEncoder().encode(JSON.stringify(metadata)); mediaType = "application/json";
          session.installed = { metadata, failure: refreshFailure, failedServers };
        } else {
          const blob = await fetchBestdoriFileBlob(resource.source.assetBaseUrl,
            resource.kind === "audio" ? "audio/mpeg" : "image/png", "官方选曲资源");
          bytes = new Uint8Array(await blob.arrayBuffer());
          mediaType = detectUserMediaType(bytes) ?? "";
          if (!mediaType.startsWith(resource.kind === "audio" ? "audio/" : "image/"))
            throw new Error(`官方资源未返回有效的${resource.kind === "audio" ? "音频" : "图片"}：${resource.source.assetBaseUrl}`);
        }
        return resourceAccepted({ descriptor: resource, files: [{ logicalPath: "payload", mediaType, bytes }] });
      } catch (error) {
        // Keep the complete old master while reusing this attempt's media scan.
        if (resource.ref.id === metadataDescriptor.ref.id && previous) {
          const refreshFailure = userFacingReason(error) ?? OFFICIAL_LIBRARY_UNAVAILABLE;
          appLog("warn", "official.catalog-offline", { error });
          try {
            const sourceMedia = await (mediaScan ?? fetchOfficialSourceMedia(cachedSourceMedia(previous)));
            const metadata = { ...previous, sourceMedia };
            session.installed = { metadata, failure: refreshFailure, failedServers: [] };
            return resourceAccepted({ descriptor: resource, files: [{ logicalPath: "payload", mediaType: "application/json",
              bytes: new TextEncoder().encode(JSON.stringify(metadata)) }] });
          } catch (repairError) {
            appLog("warn", "official.media-catalog-repair-failed", { error: repairError });
          }
        }
        return resourceRejected("catalog-unavailable", "official.download-failed", String(error), userFacingReason(error) ?? undefined,
          networkFailureKind(error));
      }
    },
  };
  const session = accepted(officialMusicSession(manager, provider));
  accepted(manager.registerNetworkResource(metadataDescriptor));
  // Read an installed record without initiating an implicit network refresh.
  const cached = !previous && accepted(await manager.listResources({ provider: owner })).find(item => item.ref.id === metadataDescriptor.ref.id && item.files !== null);
  if (cached) {
    try {
      const receipt = accepted(await manager.createSnapshotFromRefs({ catalog: cached.ref }));
      const lease = accepted(await manager.acquireSnapshot(receipt.snapshotId));
      try {
        previous = parseLibraryMetadata(JSON.parse(new TextDecoder().decode(await lease.readBytes("catalog", "payload"))));
      }
      finally { await lease.release(); }
    } catch (error) { appLog("warn", "official.catalog-cache-invalid", { error }); }
  }
  /** One network revalidation through the provider; offline falls back to the cache it started from. */
  const refresh = async (): Promise<{ metadata: LibraryMetadata | undefined; error: string; unreachable?: boolean; failedServers?: readonly MasterServer[] }> => {
    const before = session.installed;
    try {
      accepted(await manager.ensureAvailable(metadataDescriptor.ref, { refresh: true }));
      const installed = session.installed;
      if (!installed || installed === before) throw new UserFacingError(OFFICIAL_LIBRARY_UNAVAILABLE);
      return { metadata: installed.metadata, error: installed.failure, failedServers: installed.failedServers };
    } catch (failure) {
      appLog("warn", "official.catalog-offline", { error: failure });
      return { metadata: previous, error: userFacingReason(failure) ?? OFFICIAL_LIBRARY_UNAVAILABLE, unreachable: isNetworkUnreachable(failure) };
    }
  };
  if (options.cacheOnly && !previous) {
    return { library: await buildLibrary(manager, undefined, "", progress) };
  }
  if (previous) {
    // The cached library opens at once. Revalidation runs as background transfers (no download screen) and
    // replaces the library when it finishes; pages opened after that read the new one.
    const cachedPrevious = previous;
    const opened = library.metadata === cachedPrevious ? library : await buildLibrary(manager, cachedPrevious, "", progress);
    return { library: opened, revalidate: () => inBackgroundNetwork(async () => {
      const finish = startOperation("official.background-refresh");
      try {
        const refreshed = await refresh();
        if (!refreshed.metadata || refreshed.metadata === cachedPrevious) {
          library = { ...opened, error: refreshed.error, failedServers: refreshed.failedServers };
          libraryState = loadedState(library);
          emitLibraryChanged();
          finish(undefined, { changed: false, error: refreshed.error });
          return;
        }
        const next = await buildLibrary(manager, refreshed.metadata, refreshed.error, () => {}, false, refreshed.failedServers);
        library = next;
        // A failed revalidation (offline) keeps the cached state so opening the selection page later tries again.
        libraryState = loadedState(next);
        emitLibraryChanged();
        finish(undefined, { changed: true, songs: next.songs.length, error: refreshed.error });
      } catch (error) { finish(error); }
    }) };
  }
  const refreshed = await refresh();
  return { library: await buildLibrary(manager, refreshed.metadata, refreshed.error, progress, refreshed.unreachable, refreshed.failedServers) };
}

/** Songs, media bindings and the limited skin list built from one library metadata. */
async function buildLibrary(manager: ApplicationResourceManager, metadata: LibraryMetadata | undefined, error: string,
  progress: (ratio: number) => void, unreachable = false, failedServers?: readonly MasterServer[]): Promise<OfficialLibrary> {
  // The limited skin list is read from the same masters the library carries, online or from the cache.
  setOfficialLimitedSkins(limitedSkinsFromMasters(metadata?.masters ?? {}));
  mediaManager = manager;
  if (!metadata) return { songs: [], metadata: null, media: new Map(), error, mediaFailures: [], unreachable };
  for (const failure of metadata.sourceMedia?.failures ?? []) {
    appLog("warn", "official.media-catalog-incomplete", { failure });
  }
  const songs: OfficialSong[] = [];
  const startupTime = Date.now();
  const masterSongs = new Map(metadata.official.master.masterMusicList.entries.map(song => [song.musicId, song]));
  const specialNoteDifficulties = new Map<number, string[]>();
  for (const diff of metadata.official.master.masterMusicDifficultyList.entries) {
    if (!diff.enableSpecialNotes) continue;
    const list = specialNoteDifficulties.get(diff.musicId);
    if (list) list.push(diff.difficulty); else specialNoteDifficulties.set(diff.musicId, [diff.difficulty]);
  }
  const resources = new Map<string, { candidates: NetworkResourceDescriptor[]; slot: string }>();
  const missingJackets: string[] = [];
  for (const [id, info] of Object.entries(metadata.songs)) {
    if (!officialPublished(info, startupTime)) continue;
    const available = officialAvailable(info, startupTime);
    if (!available.length) continue;
    const jacketName = info.jacketImage[info.jacketImage.length - 1]?.toLowerCase() ?? "";
    const legacyLocation = (url: string | undefined) => {
      if (!url) return [];
      const match = new URL(url).pathname.match(/^\/assets\/(jp|cn|tw|en|kr)\/(.+)$/);
      if (!match) throw new Error(`官方缓存资源路径无效：${url}`);
      return isOfficialServer(match[1]!) ? [{ server: match[1], logicalPath: match[2]!, url }] : [];
    };
    const jackets = availableOfficialMedia(metadata.sourceMedia?.jackets[jacketName] ?? legacyLocation(metadata.jacketUrls
      ? metadata.jacketUrls[jacketName] : buildBestdoriSongJacketUrl(Number(id), info)));
    const jacketSlot = `jacket.${id}`;
    if (jackets.length) {
      resources.set(jacketSlot, { candidates: jackets.map(value => descriptor(value.logicalPath, value.url, "image", value.server)), slot: jacketSlot });
    } else {
      missingJackets.push(jacketSlot);
      appLog("warn", "official.media-unavailable", { slot: jacketSlot, error: "封面未收录在资源站清单中", jacketName });
    }
    const previews = availableOfficialMedia(metadata.sourceMedia?.previews[info.bgmId] ?? legacyLocation(metadata.previewUrls[info.bgmId]));
    const previewSlot = previews.length ? `preview.${id}` : null;
    if (previewSlot) resources.set(previewSlot, { slot: previewSlot,
      candidates: previews.map(value => descriptor(value.logicalPath, value.url, "audio", value.server)) });
    const master = masterSongs.get(Number(id));
    if (!master) throw new Error(`官方缓存歌曲缺少主表记录：${id}`);
    songs.push({ id: Number(id), server: metadata.songServers?.[id] ?? "jp", info, master, title: officialText(info.musicTitle),
      hasMv: (metadata.official.master.masterMusicVideoListMap.entries[id]?.entries ?? []).some(video => inPeriod(video.startAt, video.endAt, startupTime)),
      has3d: (metadata.official.master.masterMusicVideo3dIdListMap.entries[id]?.entries ?? []).some(videoId => {
        const video = metadata!.official.master.masterMusicVideo3dMap.entries[String(videoId)];
        return !!video && inPeriod(video.startAt, video.endAt, startupTime);
      }),
      specialNotes: (specialNoteDifficulties.get(Number(id)) ?? [])
        .map(difficulty => difficulty.toUpperCase() as OfficialDifficulty).filter(diff => available.includes(diff)),
      artist: officialText(metadata.bands[String(info.bandId)]?.bandName), available, jacketSlot, previewSlot });
  }
  // Jackets and previews are fetched when a page first shows or plays them, not at startup: all of them (some
  // 500 MB, most of it the chorus samples) held the first start behind the download screen.
  const failures: string[] = [...missingJackets, ...songs.filter(song => !song.previewSlot).map(song => `preview.${song.id}`)];
  const media = new Map([...resources.values()].map(({ slot, candidates }) => [slot, candidates] as const));
  progress(1);
  appLog("info", "official.startup-ready", { songs: songs.length, media: media.size, failures: failures.length, offline: !!error });
  return { songs, metadata, media, error, failedServers, mediaFailures: failures };
}
function inPeriod(start: number | undefined, end: number | undefined, now: number) {
  return (!start || start <= now) && (!end || end > now);
}
