import type {
  ApplicationResourceDescriptor,
  BuiltinResourceDescriptor,
  NetworkResourceDescriptor,
  ResourceCatalogSnapshot,
  ResourceDescriptor,
  ResourceFileRecord,
  ResourceRef,
  ResourceResult,
  ResourceSnapshotId,
  ResourceSnapshotReceipt,
  UserMediaPurpose,
  UserResourceDescriptor,
  WorkspaceMediaProvenance,
} from "./contracts";

export interface ResourceInstallFile {
  readonly logicalPath: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/**
 * A package file the platform downloaded straight into its own storage: the webview holds a token for it, not
 * its bytes. Only the backend of that platform takes these.
 */
export interface StagedResourceInstallFile {
  readonly logicalPath: string;
  readonly mediaType: string;
  readonly stagedToken: string;
  readonly byteLength: number;
}

export interface ResourceInstallInput {
  readonly descriptor: NetworkResourceDescriptor;
  readonly files: readonly (ResourceInstallFile | StagedResourceInstallFile)[];
}

export interface BuiltinResourceInstallInput {
  readonly descriptor: BuiltinResourceDescriptor;
  readonly files: readonly ResourceInstallFile[];
}

/** A builtin resource whose files the backend reads from the application's own payload at `assetPath`. */
export interface BuiltinAssetInstallInput {
  readonly descriptor: BuiltinResourceDescriptor;
  readonly files: readonly {
    readonly logicalPath: string;
    readonly mediaType: string;
    readonly integrity: { readonly byteLength: number; readonly sha256: string };
    readonly assetPath: string;
  }[];
}

export interface UserMediaImportInput {
  readonly purpose: UserMediaPurpose;
  readonly fileName: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface WorkspaceMediaImportInput extends UserMediaImportInput {
  readonly provenance: WorkspaceMediaProvenance;
}

export interface LegacyMediaRecoveryStatus {
  readonly completed: boolean;
  readonly migratedActiveCount: number;
  readonly archivedUserCount: number;
  readonly removedProviderMediaCount: number;
  readonly blockedCount: number;
}

export interface StoredResourceRecord {
  readonly revision: string;
  readonly descriptor: ApplicationResourceDescriptor;
  readonly files: readonly ResourceFileRecord[];
}

export interface OpenedResourceSnapshot extends ResourceSnapshotReceipt {
  readonly filesBySlot: Readonly<Record<string, readonly ResourceFileRecord[]>>;
}


export interface CustomCardInstallMediaFile {
  readonly sha256: string;
  readonly byteLength: number;
  readonly mediaType: string;
  /** Omit to reuse an already stored, integrity-verified blob for this hash. */
  readonly bytes?: Uint8Array;
}

export interface CustomCardInstallInput {
  readonly cardId: string;
  readonly title: string;
  readonly manifestJson: string;
  readonly media: readonly CustomCardInstallMediaFile[];
  readonly nowMs?: number;
}

export interface CustomCardManifestEntry {
  readonly descriptor: UserResourceDescriptor;
  readonly manifestJson: string | null;
  readonly readError?: string | null;
}

export interface ApplicationResourceBackend {
  installUserImage(
    purpose: "display-image" | "card-display-portrait" | "card-light-background",
    input: ResourceInstallFile,
  ): Promise<ResourceResult<StoredResourceRecord>>;
  installCustomCard(input: CustomCardInstallInput): Promise<ResourceResult<StoredResourceRecord>>;
  readCustomCardManifests(): Promise<ResourceResult<readonly CustomCardManifestEntry[]>>;
  readSkinThumbnail(key: string): Promise<ResourceResult<Uint8Array | null>>;
  writeSkinThumbnail(key: string, bytes: Uint8Array): Promise<ResourceResult<void>>;
  initialize(): Promise<ResourceResult<readonly StoredResourceRecord[]>>;
  listRecords(): Promise<ResourceResult<readonly StoredResourceRecord[]>>;
  readRecord(ref: ResourceRef): Promise<ResourceResult<StoredResourceRecord>>;
  installBuiltinResource(input: BuiltinResourceInstallInput): Promise<ResourceResult<StoredResourceRecord>>;
  /** Installs from the application payload without the page reading it; rejected where that payload is not there. */
  installBuiltinResourceFromAssets?(input: BuiltinAssetInstallInput): Promise<ResourceResult<StoredResourceRecord>>;
  installNetworkResource(input: ResourceInstallInput): Promise<ResourceResult<StoredResourceRecord>>;
  importWorkspaceMedia(input: WorkspaceMediaImportInput): Promise<ResourceResult<StoredResourceRecord>>;
  /** Imports a download the platform staged in its store; the backend finds its format and checks it for `purpose`. */
  importStagedWorkspaceMedia?(input: {
    readonly purpose: UserMediaPurpose; readonly fileName: string; readonly stagedToken: string;
    readonly provenance: WorkspaceMediaImportInput["provenance"];
  }): Promise<ResourceResult<StoredResourceRecord>>;
  reconcileWorkspaceMedia(refs: readonly ResourceRef[]): Promise<ResourceResult<void>>;
  finalizeLegacyMediaMigration(
    migratedActiveRefs: readonly ResourceRef[],
  ): Promise<ResourceResult<LegacyMediaRecoveryStatus>>;
  loadCatalogSnapshot(provider: string): Promise<ResourceResult<ResourceCatalogSnapshot | null>>;
  commitCatalogSnapshot(snapshot: ResourceCatalogSnapshot): Promise<ResourceResult<void>>;
  createSnapshot(
    slots: Readonly<Record<string, ResourceRef>>,
  ): Promise<ResourceResult<OpenedResourceSnapshot>>;
  openSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<OpenedResourceSnapshot>>;
  readSnapshotFile(
    snapshotId: ResourceSnapshotId,
    slot: string,
    logicalPath: string,
  ): Promise<ResourceResult<Uint8Array>>;
  /** The file as a Blob whose data never enters the page's memory. Absent where the backend holds bytes itself. */
  readSnapshotFileBlob?(
    snapshotId: ResourceSnapshotId,
    slot: string,
    logicalPath: string,
    mediaType: string,
  ): Promise<ResourceResult<Blob>>;
  /** The movie container the stored file is, or null when it is neither MP4 nor WebM. */
  inspectSnapshotMovie?(
    snapshotId: ResourceSnapshotId,
    slot: string,
    logicalPath: string,
  ): Promise<ResourceResult<"mp4" | "webm" | null>>;
  releaseSnapshot(snapshotId: ResourceSnapshotId): Promise<ResourceResult<void>>;
  verify(ref: ResourceRef): Promise<ResourceResult<ResourceDescriptor>>;
  remove(ref: ResourceRef): Promise<ResourceResult<void>>;
  collectGarbage(): Promise<ResourceResult<void>>;
}

export interface ResourceCatalogProvider {
  readonly provider: string;
  /** Consumer-required package structure, shared by cache reuse and new installs. */
  validatePackageFiles?(
    descriptor: NetworkResourceDescriptor,
    paths: readonly string[],
  ): ResourceResult<void>;
  validateCachedPackageFiles?(
    descriptor: NetworkResourceDescriptor,
    paths: readonly string[],
  ): ResourceResult<void>;
  refresh(
    previous: ResourceCatalogSnapshot | null,
  ): Promise<ResourceResult<ResourceCatalogSnapshot>>;
  install(
    descriptor: NetworkResourceDescriptor,
  ): Promise<ResourceResult<ResourceInstallInput>>;
}

export interface ResourceObjectUrlFactory {
  create(bytes: Uint8Array, mediaType: string): string;
  /** An address for a Blob the platform already holds; revoked like any other. */
  createFromBlob?(blob: Blob): string;
  revoke(url: string): void;
}
