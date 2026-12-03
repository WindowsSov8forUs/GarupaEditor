import { decodeBase64, encodeBase64 } from "../../base64";
import { invoke as invokeRaw } from "@tauri-apps/api/core";
import { loggedInvoke as invoke } from "../../logging/applicationLogger";
import type {
  ApplicationResourceBackend,
  BuiltinResourceInstallInput,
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

export class TauriApplicationResourceBackend implements ApplicationResourceBackend {
  /**
   * Reads still in flight, by snapshot. A read runs on a worker thread and a release does not, so a release
   * sent after a read could reach the store first and close the snapshot under it; a release waits for them.
   */
  private readonly snapshotReads = new Map<string, Set<Promise<unknown>>>();

  async installDisplayImage(input: ResourceInstallFile): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_install_display_image", { file: {
      logicalPath: input.logicalPath, mediaType: input.mediaType, base64Data: encodeBase64(input.bytes),
    } });
  }
  async readSkinThumbnail(key: string): Promise<ResourceResult<Uint8Array | null>> {
    const result = await invokeResult<string | null>("resource_read_skin_thumbnail", { key });
    if (result.status === "rejected") return result;
    return resourceAccepted(result.value === null ? null : decodeBase64(result.value));
  }
  async writeSkinThumbnail(key: string, bytes: Uint8Array): Promise<ResourceResult<void>> {
    return invokeResult("resource_write_skin_thumbnail", { key, base64Data: encodeBase64(bytes) });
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

  async installNetworkResource(input: ResourceInstallInput): Promise<ResourceResult<StoredResourceRecord>> {
    return invokeResult("resource_install_network_package", {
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
      // Android's webview cannot send a binary request body (Tauri would spell it as a JSON number array), so it
      // keeps base64 text in small chunks; everywhere else the bytes are the request body.
      const binaryBody = !/Android/i.test(navigator.userAgent);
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
    return mapSnapshot(result);
  }

  async openSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<OpenedResourceSnapshot>> {
    const result = await invokeResult<TauriOpenedSnapshot>("resource_open_snapshot", { snapshotId });
    return mapSnapshot(result);
  }

  async readSnapshotFile(
    snapshotId: ResourceSnapshotId,
    slot: string,
    logicalPath: string,
  ): Promise<ResourceResult<Uint8Array>> {
    // The file arrives as the response body (an ArrayBuffer), or on Android as base64 text.
    const request = invokeResult<ArrayBuffer | readonly number[] | string>("resource_read_snapshot_file", {
      snapshotId,
      slot,
      logicalPath,
    });
    let reads = this.snapshotReads.get(snapshotId);
    if (!reads) { reads = new Set(); this.snapshotReads.set(snapshotId, reads); }
    reads.add(request);
    let result: ResourceResult<ArrayBuffer | readonly number[] | string>;
    try {
      result = await request;
    } finally {
      reads.delete(request);
      if (reads.size === 0 && this.snapshotReads.get(snapshotId) === reads) this.snapshotReads.delete(snapshotId);
    }
    if (result.status === "rejected") return result;
    // When the webview blocks the IPC's own protocol, Tauri falls back to passing the bytes as a number array.
    if (result.value instanceof ArrayBuffer) return resourceAccepted(new Uint8Array(result.value));
    if (Array.isArray(result.value)) return resourceAccepted(Uint8Array.from(result.value));
    if (typeof result.value === "string") {
      try { return resourceAccepted(decodeBase64(result.value)); } catch { /* reported below */ }
    }
    return resourceRejected(
      "resource-integrity",
      "resources.tauri.invalid-binary-response",
      "The Tauri resource backend returned malformed binary transport data.",
    );
  }

  async releaseSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<void>> {
    const reads = this.snapshotReads.get(snapshotId);
    if (reads) await Promise.allSettled([...reads]);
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
async function rawResult(command: string, body: Uint8Array, headers: Record<string, string>): Promise<ResourceResult<void>> {
  try {
    await invokeRaw<void>(command, body, { headers });
    return resourceAccepted(undefined);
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
