import { bytesFromIpc, encodeBase64 } from "../../base64";
import { convertFileSrc, invoke as invokeRaw } from "@tauri-apps/api/core";
import { appLog, loggedInvoke as invoke } from "../../logging/applicationLogger";
import { discardUploadedFiles, nativeByteChannelAvailable, sentBytes, uploadBytesNatively } from "../../nativeByteChannel";
import type {
  ApplicationResourceBackend,
  BuiltinAssetInstallInput,
  BuiltinResourceInstallInput,
  CustomCardInstallInput,
  CustomCardManifestEntry,
  LegacyMediaRecoveryStatus,
  OpenedResourceSnapshot,
  ResourceInstallInput,
  ResourceInstallFile,
  StoredResourceRecord,
  WorkspaceMediaImportInput,
} from "../backend";
import {
  resourceAccepted,
  resourceRejected,
  type ResourceCatalogSnapshot,
  type ResourceDescriptor,
  type ResourceRef,
  type ResourceResult,
  type ResourceSnapshotId,
} from "../contracts";

interface TauriOpenedSnapshot {
  readonly snapshotId: string;
  readonly slots: Readonly<Record<string, ResourceRef>>;
  readonly revisions: Readonly<Record<string, string>>;
  readonly filesBySlot: OpenedResourceSnapshot["filesBySlot"];
}

/**
 * Whether a command can take bytes as its request body. Not on Android: its webview cannot send a binary body
 * (Tauri would spell it as a JSON number array), so bytes go there as base64 text.
 */
const binaryRequestBody = typeof navigator === "undefined" || !/Android/i.test(navigator.userAgent);

/**
 * A snapshot file at least this long is read on Android through the snapshot file scheme, in pieces: the IPC
 * there delivers a file as base64 text, which the page decodes on its main thread. Not only the MV: on the Android
 * test device, also taking the UI and result files this way loaded a live about 1.8 s sooner than with 8 MiB.
 */
const STREAMED_READ_MINIMUM = 512 * 1024;
const STREAMED_READ_PIECE = 8 * 1024 * 1024;
const STREAMED_READ_CONCURRENCY = 3;
/** The scheme the native side serves open snapshots' files under (SNAPSHOT_FILE_SCHEME in resource_manager.rs). */
const SNAPSHOT_FILE_SCHEME = "garupa-snapshot";

/** The address of one snapshot file: its name is unpadded URL-safe base64 of `[snapshotId, slot, logicalPath]`. */
function snapshotFileUrl(snapshotId: string, slot: string, logicalPath: string): string {
  const name = encodeBase64(new TextEncoder().encode(JSON.stringify([snapshotId, slot, logicalPath])))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return convertFileSrc(name, SNAPSHOT_FILE_SCHEME);
}

/**
 * Fetches a file of `byteLength` bytes from `url` in pieces, a few at a time, handing each piece's response and
 * place to `take`. Throws when any piece fails.
 */
async function fetchInPieces(url: string, byteLength: number,
  take: (response: Response, index: number, offset: number, length: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < byteLength) {
      const offset = next;
      const length = Math.min(STREAMED_READ_PIECE, byteLength - offset);
      next += length;
      const response = await fetch(`${url}?offset=${offset}&length=${length}`, { cache: "no-store" });
      if (response.status !== 200) throw new Error(`snapshot file piece status ${response.status}`);
      await take(response, offset / STREAMED_READ_PIECE, offset, length);
    }
  };
  await Promise.all(Array.from({ length: STREAMED_READ_CONCURRENCY }, worker));
}

/** Reads a file of `byteLength` bytes from `url` in pieces into one buffer. */
async function readInPieces(url: string, byteLength: number): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(byteLength);
  await fetchInPieces(url, byteLength, async (response, _index, offset, length) => {
    const piece = new Uint8Array(await response.arrayBuffer());
    if (piece.byteLength !== length) throw new Error("snapshot file piece length differs from the request");
    bytes.set(piece, offset);
  });
  return bytes;
}

function invalidBinaryResponse<T>(): ResourceResult<T> {
  return resourceRejected(
    "resource-integrity",
    "resources.tauri.invalid-binary-response",
    "The Tauri resource backend returned malformed binary transport data.",
  );
}

export class TauriApplicationResourceBackend implements ApplicationResourceBackend {
  /**
   * Reads still in flight, by snapshot. A read runs on a worker thread and a release does not, so a release
   * sent after a read could reach the store first and close the snapshot under it; a release waits for them.
   */
  private readonly snapshotReads = new Map<string, Set<Promise<unknown>>>();
  /** File lengths of the snapshots this backend opened, by snapshot, then by slot and logical path. */
  private readonly snapshotFileLengths = new Map<string, Map<string, number>>();

  private rememberFileLengths(result: ResourceResult<OpenedResourceSnapshot>): ResourceResult<OpenedResourceSnapshot> {
    if (result.status === "accepted") {
      const lengths = new Map<string, number>();
      for (const [slot, files] of Object.entries(result.value.filesBySlot)) {
        for (const file of files) lengths.set(JSON.stringify([slot, file.logicalPath]), file.integrity.byteLength);
      }
      this.snapshotFileLengths.set(result.value.snapshotId, lengths);
    }
    return result;
  }

  /** The file's bytes: on Android a large file comes in pieces through the snapshot file scheme, else over the IPC. */
  private async requestSnapshotFile(snapshotId: string, slot: string, logicalPath: string): Promise<ResourceResult<unknown>> {
    const byteLength = this.snapshotFileLengths.get(snapshotId)?.get(JSON.stringify([slot, logicalPath]));
    if (!binaryRequestBody && byteLength !== undefined && byteLength >= STREAMED_READ_MINIMUM) {
      const start = performance.now();
      try {
        const bytes = await readInPieces(snapshotFileUrl(snapshotId, slot, logicalPath), byteLength);
        appLog("info", "resources.snapshot.streamed-read", { slot, byteLength, durationMs: Math.round(performance.now() - start) });
        return resourceAccepted(bytes.buffer);
      } catch (error) {
        // The IPC still delivers the file, only slower.
        appLog("warn", "resources.snapshot.streamed-read-failed", { slot, byteLength, error });
      }
    }
    return invokeResult<unknown>("resource_read_snapshot_file", { snapshotId, slot, logicalPath });
  }

  async installUserImage(
    purpose: "display-image" | "card-display-portrait" | "card-light-background",
    input: ResourceInstallFile,
  ): Promise<ResourceResult<StoredResourceRecord>> {
    if (binaryRequestBody && input.mediaType === "image/png") {
      return rawResult("resource_install_user_image_bytes", input.bytes, { "x-image-purpose": purpose });
    }
    const sent = await sentBytes(input.bytes, encodeBase64);
    return invokeResult("resource_install_user_image", {
      purpose,
      file: { logicalPath: input.logicalPath, mediaType: input.mediaType, ...("base64" in sent ? { base64Data: sent.base64 } : {}) },
      ...("uploadToken" in sent ? { uploadToken: sent.uploadToken } : {}),
    });
  }

  async installCustomCard(input: CustomCardInstallInput): Promise<ResourceResult<StoredResourceRecord>> {
    const begun = await invokeResult<string>("resource_begin_custom_card_install", {
      input: {
        cardId: input.cardId,
        title: input.title,
        manifestJson: input.manifestJson,
        nowMs: input.nowMs ?? null,
        media: input.media.map((item) => ({
          sha256: item.sha256,
          byteLength: item.byteLength,
          mediaType: item.mediaType,
          hasBytes: item.bytes !== undefined,
        })),
      },
    });
    if (begun.status === "rejected") return begun;
    const transactionId = begun.value;
    try {
      const seenHashes = new Set<string>();
      for (const item of input.media) {
        if (seenHashes.has(item.sha256)) continue;
        seenHashes.add(item.sha256);
        if (item.bytes === undefined) continue;
        const chunkSize = binaryRequestBody ? 8 * 1024 * 1024 : 512 * 1024;
        for (let offset = 0; offset < item.bytes.byteLength; offset += chunkSize) {
          const chunk = item.bytes.subarray(offset, Math.min(item.bytes.byteLength, offset + chunkSize));
          const appended = binaryRequestBody
            ? await rawResult("resource_append_custom_card_blob_bytes", chunk, {
                "x-transaction-id": transactionId,
                "x-blob-sha256": item.sha256,
              })
            : await invokeResult<void>("resource_append_custom_card_blob_chunk", {
                transactionId,
                sha256: item.sha256,
                chunkBase64: encodeBase64(chunk),
              });
          if (appended.status === "rejected") return appended;
        }
      }
      return await invokeResult("resource_commit_custom_card_install", { transactionId });
    } finally {
      await invokeResult<void>("resource_abort_custom_card_install", { transactionId });
    }
  }
  async readCustomCardManifests(): Promise<ResourceResult<readonly CustomCardManifestEntry[]>> {
    return invokeResult<readonly CustomCardManifestEntry[]>("resource_read_custom_card_manifests");
  }
  async readSkinThumbnail(key: string): Promise<ResourceResult<Uint8Array | null>> {
    const result = await invokeResult<unknown>("resource_read_skin_thumbnail", { key });
    if (result.status === "rejected") return result;
    if (result.value === null) return resourceAccepted(null);
    const bytes = bytesFromIpc(result.value);
    return bytes === null ? invalidBinaryResponse() : resourceAccepted(bytes);
  }
  async writeSkinThumbnail(key: string, bytes: Uint8Array): Promise<ResourceResult<void>> {
    // A header carries ASCII only; the key is JSON text that may hold any character.
    if (binaryRequestBody) {
      return rawResult("resource_write_skin_thumbnail_bytes", bytes, { "x-thumbnail-key": encodeBase64(new TextEncoder().encode(key)) });
    }
    const sent = await sentBytes(bytes, encodeBase64);
    return invokeResult("resource_write_skin_thumbnail",
      "uploadToken" in sent ? { key, uploadToken: sent.uploadToken } : { key, base64Data: sent.base64 });
  }
  async initialize(): Promise<ResourceResult<readonly StoredResourceRecord[]>> {
    return invokeResult("resource_initialize");
  }

  async listRecords(): Promise<ResourceResult<readonly StoredResourceRecord[]>> {
    return invokeResult("resource_list_records");
  }

  async readRecord(ref: ResourceRef): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_read_record", { reference: ref });
  }

  async installBuiltinResource(input: BuiltinResourceInstallInput): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_install_builtin_package", {
      input: {
        descriptor: input.descriptor,
        files: input.files.map((file) => ({
          logicalPath: file.logicalPath,
          mediaType: file.mediaType,
          base64Data: encodeBase64(file.bytes),
        })),
      },
    });
  }

  async installBuiltinResourceFromAssets(input: BuiltinAssetInstallInput): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_install_builtin_assets", {
      descriptor: input.descriptor,
      files: input.files.map(file => ({
        logicalPath: file.logicalPath, mediaType: file.mediaType, assetPath: file.assetPath,
        byteLength: file.integrity.byteLength, sha256: file.integrity.sha256,
      })),
    });
  }

  async installNetworkResource(input: ResourceInstallInput): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_install_network_package", {
      input: {
        descriptor: input.descriptor,
        files: input.files.map((file) => ({
          logicalPath: file.logicalPath,
          mediaType: file.mediaType,
          ...("stagedToken" in file ? { stagedToken: file.stagedToken } : { base64Data: encodeBase64(file.bytes) }),
        })),
      },
    });
  }

  async importWorkspaceMedia(input: WorkspaceMediaImportInput): Promise<ResourceResult<StoredResourceRecord>> {
    const begun = await invokeResult<string>("resource_begin_workspace_media_import", {
      input: {
        purpose: input.purpose,
        fileName: input.fileName,
        mediaType: input.mediaType,
        provenance: input.provenance,
      },
    });
    if (begun.status === "rejected") return begun;
    const transactionId = begun.value;
    try {
      // Android, where the webview has the byte channel: the whole file goes through it and becomes the import's
      // content. A failure there leaves the import empty, and the chunks below still deliver the file.
      if (!binaryRequestBody && nativeByteChannelAvailable()) {
        const start = performance.now();
        try {
          const uploadToken = await uploadBytesNatively(input.bytes);
          const adopted = await invokeResult<void>("resource_adopt_workspace_media_upload", { transactionId, uploadToken });
          if (adopted.status === "accepted") {
            appLog("info", "resources.workspace-import.byte-channel", { byteLength: input.bytes.byteLength, durationMs: Math.round(performance.now() - start) });
            return await invokeResult("resource_commit_workspace_media_import", { transactionId });
          }
          await discardUploadedFiles([uploadToken]);
          throw new Error(adopted.failure.boundary);
        } catch (error) {
          appLog("warn", "resources.workspace-import.byte-channel-failed", { byteLength: input.bytes.byteLength, error });
        }
      }
      // Base64 text goes in small chunks; a binary body can be large.
      const binaryBody = binaryRequestBody;
      const chunkSize = binaryBody ? 8 * 1024 * 1024 : 512 * 1024;
      for (let offset = 0; offset < input.bytes.byteLength; offset += chunkSize) {
        const chunk = input.bytes.subarray(offset, Math.min(input.bytes.byteLength, offset + chunkSize));
        const appended = binaryBody
          ? await rawResult("resource_append_workspace_media_bytes", chunk, { "x-transaction-id": transactionId })
          : await invokeResult<void>("resource_append_workspace_media_chunk", { transactionId, chunkBase64: encodeBase64(chunk) });
        if (appended.status === "rejected") return appended;
      }
      return await invokeResult("resource_commit_workspace_media_import", { transactionId });
    } finally {
      await invokeResult<void>("resource_abort_workspace_media_import", { transactionId });
    }
  }

  async importStagedWorkspaceMedia(input: NonNullable<Parameters<NonNullable<ApplicationResourceBackend["importStagedWorkspaceMedia"]>>[0]>): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_import_staged_workspace_media", { input });
  }

  async reconcileWorkspaceMedia(refs: readonly ResourceRef[]): Promise<ResourceResult<void>> {
    return invokeResult("resource_reconcile_workspace_media", { refs });
  }

  async finalizeLegacyMediaMigration(
    migratedActiveRefs: readonly ResourceRef[],
  ): Promise<ResourceResult<LegacyMediaRecoveryStatus>> {
    return invokeResult("resource_finalize_legacy_media_migration", { migratedActiveRefs });
  }

  async loadCatalogSnapshot(provider: string): Promise<ResourceResult<ResourceCatalogSnapshot | null>> {
    return invokeResult("resource_load_catalog_snapshot", { provider });
  }

  async commitCatalogSnapshot(snapshot: ResourceCatalogSnapshot): Promise<ResourceResult<void>> {
    return invokeResult("resource_commit_catalog_snapshot", {
      provider: snapshot.provider,
      snapshot,
    });
  }

  async createSnapshot(
    slots: Readonly<Record<string, ResourceRef>>,
  ): Promise<ResourceResult<OpenedResourceSnapshot>> {
    const result = await invokeResult<TauriOpenedSnapshot>("resource_create_snapshot", { slots });
    return this.rememberFileLengths(mapSnapshot(result));
  }

  async openSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<OpenedResourceSnapshot>> {
    const result = await invokeResult<TauriOpenedSnapshot>("resource_open_snapshot", { snapshotId });
    return this.rememberFileLengths(mapSnapshot(result));
  }

  async readSnapshotFile(
    snapshotId: ResourceSnapshotId,
    slot: string,
    logicalPath: string,
  ): Promise<ResourceResult<Uint8Array>> {
    const request = this.requestSnapshotFile(snapshotId, slot, logicalPath);
    let reads = this.snapshotReads.get(snapshotId);
    if (!reads) { reads = new Set(); this.snapshotReads.set(snapshotId, reads); }
    reads.add(request);
    let result: ResourceResult<unknown>;
    try {
      result = await request;
    } finally {
      reads.delete(request);
      if (reads.size === 0 && this.snapshotReads.get(snapshotId) === reads) this.snapshotReads.delete(snapshotId);
    }
    if (result.status === "rejected") return result;
    const bytes = bytesFromIpc(result.value);
    return bytes === null ? invalidBinaryResponse() : resourceAccepted(bytes);
  }

  /**
   * The file as one Blob made of the pieces' Blobs: a Blob's data is the browser's to keep (outside the page's
   * memory, on disk when large), and joining Blobs copies nothing.
   */
  async readSnapshotFileBlob(snapshotId: ResourceSnapshotId, slot: string, logicalPath: string, mediaType: string): Promise<ResourceResult<Blob>> {
    const byteLength = this.snapshotFileLengths.get(snapshotId)?.get(JSON.stringify([slot, logicalPath]));
    if (byteLength === undefined || byteLength <= 0) {
      return resourceRejected("resource-lease-closed", "resources.tauri.snapshot-file-blob-unknown-file",
        "The snapshot file's length is known only for a snapshot this backend opened.");
    }
    const start = performance.now();
    const pieces: Blob[] = [];
    const request = fetchInPieces(snapshotFileUrl(snapshotId, slot, logicalPath), byteLength, async (response, index, _offset, length) => {
      const piece = await response.blob();
      if (piece.size !== length) throw new Error("snapshot file piece length differs from the request");
      pieces[index] = piece;
    });
    let reads = this.snapshotReads.get(snapshotId);
    if (!reads) { reads = new Set(); this.snapshotReads.set(snapshotId, reads); }
    reads.add(request);
    try {
      await request;
    } catch (error) {
      return resourceRejected("resource-platform-unavailable", "resources.tauri.snapshot-file-blob-failed",
        error instanceof Error ? error.message : String(error));
    } finally {
      reads.delete(request);
      if (reads.size === 0 && this.snapshotReads.get(snapshotId) === reads) this.snapshotReads.delete(snapshotId);
    }
    appLog("info", "resources.snapshot.blob-read", { slot, byteLength, durationMs: Math.round(performance.now() - start) });
    return resourceAccepted(new Blob(pieces, { type: mediaType }));
  }

  async inspectSnapshotMovie(snapshotId: ResourceSnapshotId, slot: string, logicalPath: string): Promise<ResourceResult<"mp4" | "webm" | null>> {
    return invokeResult("resource_inspect_snapshot_movie", { snapshotId, slot, logicalPath });
  }

  async releaseSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<void>> {
    const reads = this.snapshotReads.get(snapshotId);
    if (reads) await Promise.allSettled([...reads]);
    // Opened again later, the snapshot's lengths are learned again.
    this.snapshotFileLengths.delete(snapshotId);
    return invokeResult("resource_release_snapshot", { snapshotId });
  }

  async verify(ref: ResourceRef): Promise<ResourceResult<ResourceDescriptor>> {
    return invokeResult("resource_verify", { reference: ref });
  }

  async remove(ref: ResourceRef): Promise<ResourceResult<void>> {
    return invokeResult("resource_remove", { reference: ref });
  }

  async collectGarbage(): Promise<ResourceResult<void>> {
    return invokeResult("resource_collect_garbage");
  }
}

async function invokeResult<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<ResourceResult<T>> {
  try {
    return resourceAccepted(await invoke<T>(command, args));
  } catch (error) {
    return resourceRejected(
      "resource-platform-unavailable",
      `resources.tauri.${command.split("_").join("-")}`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

/** A command whose request body is `body` itself, with its other arguments as headers. */
async function rawResult<T = void>(command: string, body: Uint8Array, headers: Record<string, string>): Promise<ResourceResult<T>> {
  try {
    return resourceAccepted(await invokeRaw<T>(command, body, { headers }));
  } catch (error) {
    return resourceRejected(
      "resource-platform-unavailable",
      `resources.tauri.${command.split("_").join("-")}`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function mapSnapshot(
  result: ResourceResult<TauriOpenedSnapshot>,
): ResourceResult<OpenedResourceSnapshot> {
  return result.status === "rejected"
    ? result
    : resourceAccepted(Object.freeze({
        snapshotId: result.value.snapshotId as ResourceSnapshotId,
        slots: result.value.slots,
        revisions: result.value.revisions,
        filesBySlot: result.value.filesBySlot,
      }));
}
