import { networkFailureKind, withCommonCause, type DownloadFailureKind } from "../../services/downloadError";
import { describeFailure, userFacingReason } from "../../services/userFacingError";
import { appLog } from "../../logging/applicationLogger";
import { detectUserMediaType } from "../userMediaFormat";
import type {
  ResourceCatalogProvider,
  ResourceInstallInput,
  ResourceInstallFile,
  StagedResourceInstallFile,
} from "../backend";
import {
  createResourceRef,
  resourceAccepted,
  resourceRejected,
  type NetworkResourceDescriptor,
  type ResourceCatalogSnapshot,
  type ResourceResult,
} from "../contracts";
import { observeResourceIntegrity } from "../sha256";
import {
  BESTDORI_ASSET_SERVERS,
  discardBestdoriInstallFiles,
  fetchBestdoriFileBlob,
  fetchBestdoriInstallFile,
  hasSongPreviewMedia,
  fetchBestdoriJson,
  fetchBestdoriSongIndex,
  type BestdoriSongIndex,
  type BestdoriAssetFamily,
  type BestdoriAssetServer,
} from "../../services/bestdori/api";
import { explorerFolder, parseBestdoriExplorerInfo, parseBestdoriSkinNames, type BestdoriExplorerFolder,
  type BestdoriSkinName } from "../../services/bestdori/explorerParsing";

interface BestdoriNames {
  readonly note: Record<string, BestdoriSkinName>;
  readonly directional: Record<string, BestdoriSkinName>;
  readonly field: Record<string, BestdoriSkinName>;
  readonly effect: Record<string, BestdoriSkinName>;
  readonly background: Record<string, BestdoriSkinName>;
}

export function createBestdoriNetworkMediaDescriptor(input: {
  readonly server: BestdoriAssetServer;
  readonly purpose: "bgm" | "cover" | "mv" | "illust-background";
  readonly nativeId: string;
  readonly logicalPath?: string;
  readonly title: string;
  readonly url: string;
}): ResourceResult<NetworkResourceDescriptor> {
  const logicalPath = input.logicalPath ?? `media/${input.purpose}/${input.nativeId}`;
  if (!safeProviderLogicalPath(logicalPath)) {
    return resourceRejected(
      "invalid-resource-request",
      "resources.bestdori.invalid-media-logical-path",
      "Bestdori media requires one stable safe provider-native logical path.",
    );
  }
  const reference = createResourceRef(`bestdori/${input.server}/${logicalPath}`);
  if (reference.status === "rejected") return reference;
  const kind = input.purpose === "bgm" ? "audio" : input.purpose === "mv" ? "video" : "image";
  return resourceAccepted(Object.freeze({
    ref: reference.value,
    origin: "network" as const,
    kind,
    title: input.title,
    availability: "remote-only" as const,
    files: null,
    catalogObservedAt: new Date().toISOString(),
    logicalPlacement: Object.freeze({
      provider: "bestdori",
      server: input.server,
      canonicalPath: logicalPath,
      identityClass: "provider-media" as const,
    }),
    source: Object.freeze({
      provider: "bestdori",
      server: input.server,
      family: `media-${input.purpose}`,
      nativeId: input.nativeId,
      manifestUrl: null,
      assetBaseUrl: input.url,
    }),
  }));
}

export function bestdoriNoteskinSampleNativeId(nativeId: string): string {
  return nativeId === "habahiro" ? "habahiro_sample" : `${nativeId}sample`;
}

export class BestdoriApplicationResourceProvider implements ResourceCatalogProvider {
  readonly provider = "bestdori";

  validatePackageFiles(descriptor: NetworkResourceDescriptor, paths: readonly string[]): ResourceResult<void> {
    const { family, nativeId } = descriptor.source;
    const names = paths.map(path => path.replace(/\\/g, "/").split("/").pop()!.toLowerCase());
    const issues: string[] = [];
    const count = (suffix: string) => names.filter(name => name.endsWith(suffix)).length;
    const bundleFamilies = ["noteskin", "fieldskin", "bgskin", "judgeskin", "tapeffect", "stageskin", "tapseskin"];
    if (bundleFamilies.includes(family) && count(".bundle") === 0) issues.push("missing .bundle");
    if ((family === "fieldskin" || (family === "noteskin" && !nativeId.endsWith("sample"))) &&
      (count(".sprites") !== 1 || !names.includes(".sprites"))) issues.push("expected one .sprites");
    // HABAHIRO's flash uses its Root_effect recipe, not the ordinary particle derivative.
    if ((family === "judgeskin" || (family === "tapeffect" && nativeId !== "habahiro")) && count(".asset") !== 1)
      issues.push("expected one .asset");
    if (family === "judgeskin" && (count(".bundle") !== 1 || count(".png") !== 1))
      issues.push("expected one judge bundle and atlas PNG");
    if (family === "tapseskin" && count(".mp3") === 0) issues.push("missing MP3 cues");
    if (issues.length === 0) return resourceAccepted(undefined);
    appLog("warn", "resources.bestdori.incomplete-package", { resourceId: descriptor.ref.id,
      source: descriptor.source, issues, files: paths });
    return resourceRejected("resource-integrity", "resources.bestdori.incomplete-package",
      `${descriptor.ref.id}: ${issues.join("; ")}. Files: ${paths.join(", ")}`,
      "资源包缺少必要文件或存在重复元数据，请稍后重试下载。");
  }

  validateCachedPackageFiles(descriptor: NetworkResourceDescriptor, paths: readonly string[]): ResourceResult<void> {
    const structure = this.validatePackageFiles(descriptor, paths);
    if (structure.status === "rejected") return structure;
    // Direct media is one file, without an explorer package manifest.
    if (descriptor.source.manifestUrl === null || descriptor.source.family.startsWith("media-")) return structure;
    const manifest = descriptor.installedManifest;
    if (!Array.isArray(manifest) || manifest.length === 0) {
      return resourceRejected("resource-integrity", "resources.bestdori.package-manifest-unverified",
        `${descriptor.ref.id}: legacy package has no verified installation manifest.`,
        "正在更新旧版资源缓存的完整性记录。");
    }
    const normalized = normalizeManifest(manifest);
    if (normalized.status === "rejected") return normalized;
    const actual = new Set(paths);
    const missing = manifest.filter(path => !actual.has(path));
    if (missing.length || paths.length !== manifest.length || actual.size !== paths.length) {
      return resourceRejected("resource-integrity", "resources.bestdori.cached-package-incomplete",
        `${descriptor.ref.id}: installed file inventory differs from its manifest; missing=${missing.join(", ")}; actual=${paths.join(", ")}.`,
        "本地资源包文件不完整，需要重新下载。");
    }
    return structure;
  }

  async refresh(
    previous: ResourceCatalogSnapshot | null,
  ): Promise<ResourceResult<ResourceCatalogSnapshot>> {
    try {
      const { resources, refreshFailures, refreshFailureKinds } = await loadBestdoriNetworkResourceDescriptors(previous);
      const observedAt = new Date().toISOString();
      const encoded = new TextEncoder().encode(JSON.stringify(resources.map((resource) => ({
        id: resource.ref.id,
        title: resource.title,
        source: resource.source,
      }))));
      const integrity = await observeResourceIntegrity(encoded);
      if (integrity.status === "rejected") return integrity;
      const notModified = previous?.bodySha256 === integrity.value.sha256;
      return resourceAccepted(Object.freeze({
        provider: this.provider,
        freshness: Object.keys(refreshFailures).length ? "offline-cached" as const
          : notModified ? "not-modified" as const : "fresh" as const,
        refreshFailures: Object.freeze(refreshFailures),
        refreshFailureKinds: Object.freeze(refreshFailureKinds),
        observedAt,
        etag: null,
        lastModified: null,
        bodySha256: integrity.value.sha256,
        resources,
      }));
    } catch (error) {
      return resourceRejected(
        "catalog-unavailable",
        "resources.bestdori.catalog-refresh-failed",
        error instanceof Error ? error.message : String(error),
        failureNotice("更新资源目录失败", error),
        networkFailureKind(error),
      );
    }
  }

  async install(
    descriptor: NetworkResourceDescriptor,
  ): Promise<ResourceResult<ResourceInstallInput>> {
    if (descriptor.source.provider !== this.provider) {
      return resourceRejected(
        "resource-unavailable",
        "resources.bestdori.provider-mismatch",
        "The selected network resource is not owned by the Bestdori provider.",
      );
    }
    if (descriptor.source.publishedFileCount === 0) {
      return resourceRejected("resource-unavailable", "resources.bestdori.package-not-published",
        `${descriptor.ref.id}: provider catalog publishes zero files.`,
        "Bestdori 目录列出了此资源，但尚未提供文件；重试下载无法补齐，请等待资源站更新。");
    }
    if (descriptor.source.family.startsWith("media-")) {
      try {
        const logicalPath = basenameFromUrl(descriptor.source.assetBaseUrl, descriptor.source.nativeId);
        // Unless a preview already holds the bytes here, the platform downloads the media into its store and
        // imports it from there (its format found by content there too): the page never holds the file.
        if (!hasSongPreviewMedia(descriptor.source.assetBaseUrl)) {
          const fetched = await fetchBestdoriInstallFile(descriptor.source.assetBaseUrl, `bestdori ${descriptor.source.family}`);
          if ("stagedToken" in fetched) {
            return resourceAccepted(Object.freeze({
              descriptor,
              files: Object.freeze([{ logicalPath, mediaType: "application/octet-stream", stagedToken: fetched.stagedToken, byteLength: fetched.byteLength }]),
            }));
          }
        }
        const blob = await fetchBestdoriFileBlob(
          descriptor.source.assetBaseUrl,
          "application/octet-stream",
          `bestdori ${descriptor.source.family}`,
        );
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes.byteLength === 0) throw new Error("downloaded media is empty");
        const mediaType = detectUserMediaType(bytes) ?? "application/octet-stream";
        return resourceAccepted(Object.freeze({
          descriptor,
          files: Object.freeze([{ logicalPath, mediaType, bytes }]),
        }));
      } catch (error) {
        return resourceRejected(
          "resource-transaction-failed",
          "resources.bestdori.media-download-failed",
          error instanceof Error ? error.message : String(error),
        failureNotice("获取媒体失败", error),
        networkFailureKind(error),
        );
      }
    }
    const manifestUrl = descriptor.source.manifestUrl;
    if (manifestUrl === null) {
      return resourceRejected(
        "resource-unavailable",
        "resources.bestdori.dynamic-manifest-unavailable",
        "The selected Bestdori package has no dynamically discoverable complete manifest; fixed filename fallback is forbidden.",
      );
    }
    const source = descriptor.source;
    let manifest: unknown;
    try {
      manifest = await fetchBestdoriJson<unknown>(
        manifestUrl,
        `bestdori ${source.family}/${source.nativeId} manifest`,
      );
    } catch (error) {
      return resourceRejected(
        "resource-unavailable",
        "resources.bestdori.manifest-fetch-failed",
        error instanceof Error ? error.message : String(error),
        failureNotice("获取资源清单失败", error),
        networkFailureKind(error),
      );
    }
    const filenames = normalizeManifest(manifest);
    if (filenames.status === "rejected") return filenames;
    const complete = this.validatePackageFiles(descriptor, filenames.value);
    if (complete.status === "rejected") return complete;
    const files: (ResourceInstallFile | StagedResourceInstallFile)[] = [];
    for (const logicalPath of filenames.value) {
      const url = `${source.assetBaseUrl}/${encodeLogicalPath(logicalPath)}`;
      try {
        const mediaType = mediaTypeForPath(logicalPath);
        const fetched = await fetchBestdoriInstallFile(url, `bestdori ${logicalPath}`);
        files.push(Object.freeze("stagedToken" in fetched
          ? { logicalPath, mediaType, stagedToken: fetched.stagedToken, byteLength: fetched.byteLength }
          : { logicalPath, mediaType, bytes: fetched.bytes }));
        if (fetched.byteLength === 0) throw new Error("downloaded file is empty");
      } catch (error) {
        await discardBestdoriInstallFiles(files);
        return resourceRejected(
          "resource-transaction-failed",
          "resources.bestdori.package-download-failed",
          `${logicalPath}: ${error instanceof Error ? error.message : String(error)}`,
        failureNotice("获取资源文件失败", error),
        networkFailureKind(error),
        );
      }
    }
    return resourceAccepted(Object.freeze({
      descriptor: Object.freeze({ ...descriptor, installedManifest: Object.freeze([...filenames.value]) }),
      files: Object.freeze(files),
    }));
  }
}

async function loadBestdoriNetworkResourceDescriptors(previous: ResourceCatalogSnapshot | null): Promise<{
  resources: readonly NetworkResourceDescriptor[]; refreshFailures: Record<string, string>;
  refreshFailureKinds: Record<string, DownloadFailureKind>;
}> {
  const [assets, names, songResult] = await Promise.all([
    Promise.allSettled(BESTDORI_ASSET_SERVERS.map((server) =>
      fetchBestdoriJson<unknown>(`/api/explorer/${server}/assets/_info.json`, `bestdori ${server} assets info`)
        .then(value => parseBestdoriExplorerInfo(value)))),
    loadNames(),
    Promise.allSettled([fetchBestdoriSongIndex().then(index => index.value)]),
  ]);
  const refreshFailures: Record<string, string> = {};
  const refreshFailureKinds: Record<string, DownloadFailureKind> = {};
  const failed = (key: string, reason: unknown) => {
    refreshFailures[key] = String(reason);
    const kind = networkFailureKind(reason);
    if (kind !== undefined) refreshFailureKinds[key] = kind;
  };
  const song = songResult[0]!;
  if (song.status === "rejected") appLog("warn", "resources.catalog.songs-unavailable", { error: String(song.reason) });
  const observedAt = new Date().toISOString();
  const resources: NetworkResourceDescriptor[] = [];
  for (let index = 0; index < BESTDORI_ASSET_SERVERS.length; index += 1) {
    const server = BESTDORI_ASSET_SERVERS[index]!;
    const result = assets[index]!;
    if (result.status === "rejected") {
      failed(server, result.reason);
      const cached = previous?.resources.filter(resource => resource.source.server === server) ?? [];
      resources.push(...cached);
      appLog("warn", "resources.catalog.server-fallback", { server, count: cached.length, error: String(result.reason) });
      continue;
    }
    const info = result.value;
    collect(resources, server, "noteskin", explorerFolder(info, "ingameskin", "noteskin"), names, observedAt);
    collect(resources, server, "fieldskin", explorerFolder(info, "ingameskin", "fieldskin"), names, observedAt);
    collect(resources, server, "bgskin", explorerFolder(info, "ingameskin", "bgskin"), names, observedAt);
    collect(resources, server, "judgeskin", explorerFolder(info, "ingameskin", "judgeskin"), names, observedAt);
    collect(resources, server, "tapeffect", explorerFolder(info, "ingameskin", "tapeffect"), names, observedAt);
    collect(resources, server, "stageskin", explorerFolder(info, "ingameskin", "stageskin"), names, observedAt);
    collect(resources, server, "tapseskin", explorerFolder(info, "sound", "tapseskin"), names, observedAt);
    collect(resources, server, "bgm", directBgmPackages(explorerFolder(info, "sound")), names, observedAt);
    collect(resources, server, "musicjacket", explorerFolder(info, "musicjacket"), names, observedAt);
    collect(resources, server, "movie-mv", explorerFolder(info, "movie", "mv"), names, observedAt);
    if (explorerFolder(info, "sound")?.common !== undefined) resources.push(commonSoundDescriptor(server, observedAt));
    if (info.tutorial !== undefined) resources.push(tutorialDescriptor(server, observedAt));
    if (explorerFolder(info, "thumb")?.limitedskin !== undefined) resources.push(limitedSkinThumbnailDescriptor(server, observedAt));
    if (song.status === "fulfilled") collectSongMedia(resources, server, index, song.value, info, observedAt);
    else {
      failed(`${server}/musicjacket`, song.reason);
      // Keep the last verified song-derived identities without reverting this server's skin catalog.
      resources.push(...(previous?.resources.filter(resource => resource.source.server === server &&
        resource.source.family === "media-cover" && resource.logicalPlacement.canonicalPath.startsWith("musicjacket/")) ?? []));
    }
  }
  if (previous === null && assets.every(result => result.status === "rejected")) {
    throw withCommonCause(new Error(`No server catalog could be loaded: ${Object.entries(refreshFailures)
      .map(([server, error]) => `${server}: ${error}`).join("; ")}`),
      assets.flatMap(result => result.status === "rejected" ? [result.reason] : []));
  }
  const deduplicated = new Map<string, NetworkResourceDescriptor>();
  const cachedById = new Map(previous?.resources.map(resource => [resource.ref.id, resource]) ?? []);
  for (const resource of resources) {
    const cached = cachedById.get(resource.ref.id);
    deduplicated.set(resource.ref.id, resource.title === resource.source.nativeId && cached
      ? Object.freeze({ ...resource, title: cached.title }) : resource);
  }
  return { refreshFailures, refreshFailureKinds, resources: Object.freeze(Array.from(deduplicated.values()).sort((a, b) =>
    a.source.server.localeCompare(b.source.server) ||
    a.source.family.localeCompare(b.source.family) ||
    a.source.nativeId.localeCompare(b.source.nativeId))) };
}

function collect(
  output: NetworkResourceDescriptor[],
  server: BestdoriAssetServer,
  family: Exclude<BestdoriAssetFamily, "sound-common">,
  values: Record<string, unknown> | undefined,
  names: BestdoriNames,
  observedAt: string,
): void {
  if (values === undefined) return;
  for (const nativeId of Object.keys(values)) {
    const logicalPath = packageLogicalPath(family, nativeId);
    const reference = createResourceRef(`bestdori/${server}/${logicalPath}`);
    if (reference.status === "rejected") continue;
    const count = values[nativeId];
    const publishedFileCount = typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
    const source = { ...sourceFor(server, family, nativeId), ...(publishedFileCount === undefined ? {} : { publishedFileCount }) };
    output.push(Object.freeze({
      ref: reference.value,
      origin: "network" as const,
      kind: "package" as const,
      title: titleFor(family, nativeId, names),
      availability: publishedFileCount === 0 ? "unavailable" as const : "remote-only" as const,
      files: null,
      catalogObservedAt: observedAt,
      logicalPlacement: Object.freeze({
        provider: "bestdori",
        server,
        canonicalPath: packageLogicalPath(family, nativeId),
        identityClass: "provider-package" as const,
      }),
      source: Object.freeze(source),
    }));
  }
}

function collectSongMedia(
  output: NetworkResourceDescriptor[],
  server: BestdoriAssetServer,
  serverIndex: number,
  songs: BestdoriSongIndex,
  info: BestdoriExplorerFolder,
  observedAt: string,
): void {
  for (const [songIdText, song] of Object.entries(songs)) {
    if (!/^\d+$/.test(songIdText)) continue;
    const songId = Number(songIdText);
    if (!Number.isSafeInteger(songId) || songId < 1) continue;
    const title = localizedString(song.musicTitle, serverIndex) ?? `Song ${songId}`;
    const bgmId = `bgm${String(songId).padStart(3, "0")}`;
    if (explorerFolder(info, "sound")?.[bgmId] !== undefined) {
      const logicalPath = `sound/${bgmId}/${bgmId}.mp3`;
      const descriptor = createBestdoriNetworkMediaDescriptor({
        server,
        purpose: "bgm",
        nativeId: bgmId,
        logicalPath,
        title: `${title} BGM`,
        url: `https://bestdori.com/assets/${server}/sound/${bgmId}_rip/${bgmId}.mp3`,
      });
      if (descriptor.status === "accepted") output.push(Object.freeze({ ...descriptor.value, catalogObservedAt: observedAt }));
    }
    const jacket = lastSafeAssetSegment(song.jacketImage);
    if (jacket === null) continue;
    const folder = `musicjacket${String(Math.ceil(songId / 10) * 10).padStart(2, "0")}`;
    if (explorerFolder(info, "musicjacket")?.[folder] === undefined) continue;
    const file = `assets-star-forassetbundle-startapp-musicjacket-${folder}-${jacket}-jacket.png`;
    const logicalPath = `musicjacket/${folder}/${file}`;
    const descriptor = createBestdoriNetworkMediaDescriptor({
      server,
      purpose: "cover",
      nativeId: `${folder}/${jacket}`,
      logicalPath,
      title: `${title} jacket`,
      url: `https://bestdori.com/assets/${server}/musicjacket/${folder}_rip/${file}`,
    });
    if (descriptor.status === "accepted") output.push(Object.freeze({ ...descriptor.value, catalogObservedAt: observedAt }));
  }
}

function localizedString(value: unknown, index: number): string | null {
  if (!Array.isArray(value)) return null;
  const candidate = value[index];
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : null;
}

function lastSafeAssetSegment(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const candidate = value[value.length - 1];
  return typeof candidate === "string" && /^[A-Za-z0-9._-]+$/.test(candidate) ? candidate : null;
}

function directBgmPackages(sound: BestdoriExplorerFolder | undefined): Record<string, unknown> | undefined {
  if (sound === undefined) return undefined;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(sound)) {
    if (/^bgm\d+$/.test(key)) output[key] = value;
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

function sourceFor(
  server: BestdoriAssetServer,
  family: BestdoriAssetFamily,
  nativeId: string,
) {
  const logicalPath = packageLogicalPath(family, nativeId);
  const encodedLogicalPath = encodeLogicalPath(logicalPath);
  const explorerRoot = `https://bestdori.com/api/explorer/${server}/assets`;
  const assetRoot = `https://bestdori.com/assets/${server}`;
  return {
    provider: "bestdori",
    server,
    family,
    nativeId,
    manifestUrl: `${explorerRoot}/${encodedLogicalPath}.json`,
    assetBaseUrl: `${assetRoot}/${encodedLogicalPath}_rip`,
  };
}

function commonSoundDescriptor(
  server: BestdoriAssetServer,
  observedAt: string,
): NetworkResourceDescriptor {
  const reference = createResourceRef(`bestdori/${server}/sound/common`);
  if (reference.status === "rejected") throw new Error("Bestdori common sound identity is invalid");
  return Object.freeze({
    ref: reference.value,
    origin: "network" as const,
    kind: "package" as const,
    title: `${server.toUpperCase()} common sound`,
    availability: "remote-only" as const,
    files: null,
    catalogObservedAt: observedAt,
    logicalPlacement: Object.freeze({
      provider: "bestdori",
      server,
      canonicalPath: "sound/common",
      identityClass: "provider-package" as const,
    }),
    source: Object.freeze(sourceFor(server, "sound-common", "common")),
  });
}

/** Also registered by the consumer so older cached catalogs can load this package. */
export function limitedSkinThumbnailDescriptor(server: BestdoriAssetServer, observedAt: string | null): NetworkResourceDescriptor {
  const ref = createResourceRef(`bestdori/${server}/thumb/limitedskin`);
  if (ref.status === "rejected") throw new Error(ref.failure.boundary);
  return Object.freeze({
    ref: ref.value, origin: "network", kind: "package", title: "limitedskin", availability: "remote-only", files: null,
    catalogObservedAt: observedAt,
    logicalPlacement: Object.freeze({ provider: "bestdori", server, canonicalPath: "thumb/limitedskin", identityClass: "provider-package" }),
    source: Object.freeze({ provider: "bestdori", server, family: "limited-skin-thumbnail", nativeId: "limitedskin",
      manifestUrl: `https://bestdori.com/api/explorer/${server}/assets/thumb/limitedskin.json`,
      assetBaseUrl: `https://bestdori.com/assets/${server}/thumb/limitedskin_rip` }),
  });
}

function tutorialDescriptor(server: BestdoriAssetServer, observedAt: string): NetworkResourceDescriptor {
  const reference = createResourceRef(`bestdori/${server}/tutorial`);
  if (reference.status === "rejected") throw new Error(reference.failure.boundary);
  return Object.freeze({
    ref: reference.value, origin: "network", kind: "package",
    title: `${server.toUpperCase()} tutorial`, availability: "remote-only", files: null,
    catalogObservedAt: observedAt,
    logicalPlacement: Object.freeze({ provider: "bestdori", server, canonicalPath: "tutorial",
      identityClass: "provider-package" }),
    source: Object.freeze({ provider: "bestdori", server, family: "tutorial", nativeId: "tutorial",
      manifestUrl: `https://bestdori.com/api/explorer/${server}/assets/tutorial.json`,
      assetBaseUrl: `https://bestdori.com/assets/${server}/tutorial_rip` }),
  });
}

async function loadNames(): Promise<BestdoriNames> {
  const results = await Promise.allSettled([
    ...(["notes", "directionalFlicks", "lanes", "effects", "backgrounds"] as const).map(kind =>
      fetchBestdoriJson<unknown>(`/api/skin/${kind}.all.3.json`, `bestdori ${kind} skin names`).then(value => parseBestdoriSkinNames(value))),
  ]);
  const keys = ["note", "directional", "field", "effect", "background"] as const;
  return Object.fromEntries(results.map((result, index) => {
    if (result.status === "rejected") appLog("warn", "resources.catalog.names-unavailable", {
      kind: keys[index], error: String(result.reason),
    });
    return [keys[index], result.status === "fulfilled" ? result.value : {}];
  })) as unknown as BestdoriNames;
}

function titleFor(
  family: Exclude<BestdoriAssetFamily, "sound-common">,
  nativeId: string,
  names: BestdoriNames,
): string {
  const candidates = family === "noteskin"
    ? (nativeId.startsWith("directionalflick") ? names.directional : names.note)
    : family === "fieldskin"
      ? names.field
      : family === "bgskin"
        ? names.background
        : family === "tapseskin"
          ? (nativeId.startsWith("directionalflick") ? names.directional : names.effect)
          : {};
  for (const entry of Object.values(candidates)) {
    if (entry.assetBundleName !== nativeId) continue;
    const name = entry.skinName.find((value): value is string => value !== null && value.trim().length > 0);
    if (name !== undefined) return name.trim();
  }
  return nativeId;
}

/** A rejected resource's notice for users: `{what}：{reason}` when the error carries a reason written for users. */
function failureNotice(what: string, error: unknown): string | undefined {
  return userFacingReason(error) === null ? undefined : describeFailure(what, error, "line");
}

function normalizeManifest(value: unknown): ResourceResult<readonly string[]> {
  if (!Array.isArray(value) || value.length === 0) {
    return resourceRejected(
      "resource-integrity",
      "resources.bestdori.invalid-empty-manifest",
      "Bestdori package manifests must be non-empty filename arrays.",
    );
  }
  const seen = new Set<string>();
  const output: string[] = [];
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
  for (const item of value) {
    if (typeof item !== "string" || item !== item.trim() || item.includes("\\") || item.normalize("NFC") !== item) return invalidManifest();
    const path = item;
    const parts = path.split("/");
    const collisionKey = path.toLocaleLowerCase("en-US");
    if (
      path.length === 0 || path.startsWith("/") ||
      parts.some((part) => part.length === 0 || part === "." || part === ".." || part.endsWith(".") || part.endsWith(" ") || reserved.test(part)) ||
      seen.has(collisionKey)
    ) return invalidManifest();
    seen.add(collisionKey);
    output.push(path);
  }
  return resourceAccepted(Object.freeze(output));
}

function invalidManifest<T>(): ResourceResult<T> {
  return resourceRejected(
    "resource-integrity",
    "resources.bestdori.invalid-manifest-path",
    "Bestdori package manifests require unique safe relative file paths and cannot be repaired.",
  );
}

export function packageLogicalPath(family: BestdoriAssetFamily, nativeId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return `invalid/${nativeId}`;
  if (family === "sound-common") return "sound/common";
  if (family === "tapseskin") return `sound/tapseskin/${nativeId}`;
  if (family === "bgm") return `sound/${nativeId}`;
  if (family === "musicjacket") return `musicjacket/${nativeId}`;
  if (family === "movie-mv") return `movie/mv/${nativeId}`;
  return `ingameskin/${family}/${nativeId}`;
}

function safeProviderLogicalPath(value: string): boolean {
  return value.length > 0 && !value.startsWith("/") && !value.includes("\\") &&
    value.normalize("NFC") === value && value.split("/").every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== "..");
}

function encodeLogicalPath(value: string): string {
  return value.split("/").map(encodeURIComponent).join("/");
}

function basenameFromUrl(url: string, fallback: string): string {
  const tail = new URL(url).pathname.split("/").filter(Boolean).pop();
  const decoded = tail === undefined ? fallback : decodeURIComponent(tail);
  const safe = decoded.replace(/[\\/:*?"<>|]+/g, "_").trim();
  return safe.length === 0 ? fallback : safe;
}

function mediaTypeForPath(path: string): string {
  const normalized = path.toLowerCase();
  if (normalized.endsWith(".png")) return "image/png";
  if (normalized.endsWith(".mp3")) return "audio/mpeg";
  if (normalized.endsWith(".mp4")) return "video/mp4";
  if (normalized.endsWith(".webm")) return "video/webm";
  if (normalized.endsWith(".json") || normalized.endsWith(".bundle") || normalized.endsWith(".asset") || normalized.endsWith(".sprites")) {
    return "application/json";
  }
  return "application/octet-stream";
}
