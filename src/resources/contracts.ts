import type { DownloadFailureKind } from "../services/downloadError";
import { UserFacingError } from "../services/userFacingError";
export type ResourceOrigin = "builtin" | "network" | "workspace" | "user";

export type ResourceKind =
  | "image"
  | "audio"
  | "video"
  | "font"
  | "json"
  | "package";

export type ResourceAvailability =
  | "builtin-ready"
  | "installed"
  | "remote-only"
  | "update-available"
  | "offline-cached"
  | "corrupted"
  | "unavailable";

export type ResourceCatalogFreshness = "fresh" | "not-modified" | "offline-cached" | "unavailable";

export type UserMediaPurpose = "bgm" | "cover" | "mv" | "illust-background";

export type ResourcePlacementIdentityClass =
  | "application-builtin"
  | "provider-package"
  | "provider-media"
  | "user-media";

export interface ResourceLogicalPlacement {
  readonly provider: string;
  readonly server: string | null;
  readonly canonicalPath: string;
  readonly identityClass: ResourcePlacementIdentityClass;
}

declare const resourceIdBrand: unique symbol;
declare const resourceSnapshotIdBrand: unique symbol;
declare const resourceLeaseIdBrand: unique symbol;

export type ResourceId = string & { readonly [resourceIdBrand]: true };
export type ResourceSnapshotId = string & { readonly [resourceSnapshotIdBrand]: true };
export type ResourceLeaseId = string & { readonly [resourceLeaseIdBrand]: true };

export interface ResourceRef {
  readonly id: ResourceId;
}

export interface ObservedIntegrity {
  readonly byteLength: number;
  readonly sha256: string;
}

export interface ResourceFileRecord {
  readonly logicalPath: string;
  readonly mediaType: string;
  readonly integrity: ObservedIntegrity;
}

export interface ResourceDescriptor {
  readonly ref: ResourceRef;
  readonly origin: ResourceOrigin;
  readonly kind: ResourceKind;
  readonly title: string;
  readonly availability: ResourceAvailability;
  readonly files: readonly ResourceFileRecord[] | null;
  readonly catalogObservedAt: string | null;
}

export interface GlobalResourceDescriptor extends ResourceDescriptor {
  readonly logicalPlacement: ResourceLogicalPlacement;
}

export interface NetworkResourceSource {
  readonly provider: string;
  readonly server: string;
  readonly family: string;
  readonly nativeId: string;
  /** Published explorer file count; zero means the provider has no downloadable package. */
  readonly publishedFileCount?: number;
  readonly manifestUrl: string | null;
  readonly assetBaseUrl: string;
}

export interface NetworkResourceDescriptor extends GlobalResourceDescriptor {
  readonly origin: "network";
  readonly source: NetworkResourceSource;
  /** Complete provider manifest used by a successful package installation, not an inventory inferred from a legacy directory. */
  readonly installedManifest?: readonly string[];
}

export interface BuiltinResourceDescriptor extends GlobalResourceDescriptor {
  readonly origin: "builtin";
  readonly sourceUrl: string;
}

export interface WorkspaceMediaUserUploadProvenance {
  readonly kind: "user-upload";
}

export interface WorkspaceMediaNetworkProvenance {
  readonly kind: "network";
  readonly sourceRef: ResourceRef;
}

export type WorkspaceMediaProvenance =
  | WorkspaceMediaUserUploadProvenance
  | WorkspaceMediaNetworkProvenance;

export interface WorkspaceMediaDescriptor extends ResourceDescriptor {
  readonly origin: "workspace";
  readonly purpose: UserMediaPurpose;
  readonly fileName: string;
  readonly provenance: WorkspaceMediaProvenance;
}

/** Chart media is migration-only here; application display images remain global user resources. */
export type ApplicationUserPurpose =
  | "display-image"
  | "card-display-portrait"
  | "card-light-background"
  | "custom-card";

export interface UserResourceDescriptor extends GlobalResourceDescriptor {
  readonly origin: "user";
  readonly purpose: UserMediaPurpose | ApplicationUserPurpose;
  readonly fileName: string;
  /** Local-only library timestamps (never written into card.json or .gccard). */
  readonly addedAt?: number;
  readonly updatedAt?: number;
}

export type ApplicationResourceDescriptor =
  | BuiltinResourceDescriptor
  | NetworkResourceDescriptor
  | WorkspaceMediaDescriptor
  | UserResourceDescriptor;

export interface ResourceCatalogSnapshot {
  readonly provider: string;
  readonly freshness: ResourceCatalogFreshness;
  readonly observedAt: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly bodySha256: string | null;
  /** Refresh failures by server/path prefix; "*" denotes a provider-wide failure. */
  readonly refreshFailures?: Readonly<Record<string, string>>;
  /** For the refresh failures that were a download's, under the same keys: what failed in it. */
  readonly refreshFailureKinds?: Readonly<Record<string, DownloadFailureKind>>;
  readonly resources: readonly NetworkResourceDescriptor[];
}

export interface ResourceSnapshotReceipt {
  readonly snapshotId: ResourceSnapshotId;
  readonly slots: Readonly<Record<string, ResourceRef>>;
  readonly revisions: Readonly<Record<string, string>>;
  readonly filesBySlot: Readonly<Record<string, readonly ResourceFileRecord[]>>;
}

export interface ResourceLeaseFile {
  readonly logicalPath: string;
  readonly mediaType: string;
  readonly integrity: ObservedIntegrity;
}

export interface ResourceConsumerLease {
  readonly leaseId: ResourceLeaseId;
  readonly snapshotId: ResourceSnapshotId;
  readonly slots: Readonly<Record<string, ResourceRef>>;
  readonly revisions: Readonly<Record<string, string>>;
  listFiles(slot: string): readonly ResourceLeaseFile[];
  readBytes(slot: string, logicalPath: string): Promise<Uint8Array>;
  openObjectUrl(slot: string, logicalPath: string): Promise<string>;
  /**
   * A movie file as a Blob the platform assembled outside the page's own memory, with the container the store
   * found it to be (null: neither MP4 nor WebM). Null when the platform cannot: the caller reads its bytes.
   */
  readStoredMovie(slot: string, logicalPath: string): Promise<StoredMovieFile | null>;
  release(): Promise<void>;
}

export interface StoredMovieFile {
  readonly blob: Blob;
  readonly container: "mp4" | "webm" | null;
}

export type ResourceFailureCode =
  | "invalid-resource-id"
  | "invalid-resource-request"
  | "catalog-unavailable"
  | "resource-unavailable"
  | "resource-not-installed"
  | "resource-integrity"
  | "resource-transaction-failed"
  | "resource-platform-unavailable"
  | "resource-lease-closed";

export interface ResourceFailure {
  readonly code: ResourceFailureCode;
  readonly capability: string;
  readonly boundary: string;
  readonly userMessage?: string;
  /** Set when the failure is a download's: what failed in it. */
  readonly network?: DownloadFailureKind;
}

/**
 * An error for a rejected resource operation, carrying the failure: what kind of failure it was (a download's, say)
 * outlives the wording. Worded for users (a UserFacingError) when the failure has a userMessage; otherwise a plain
 * error worded `message` (by default the failure's boundary).
 */
export function resourceFailureAsError(failure: ResourceFailure, message: string = failure.boundary): Error {
  if (failure.userMessage !== undefined) return Object.assign(new UserFacingError(failure.userMessage), { failure });
  return Object.assign(new Error(message), { failure });
}

export class ResourceFailureError extends Error {
  constructor(readonly failure: ResourceFailure) {
    super(failure.userMessage ?? `${failure.capability}: ${failure.boundary}`);
    this.name = "ResourceFailureError";
  }
}

export type ResourceResult<T> =
  | { readonly status: "accepted"; readonly value: T }
  | { readonly status: "rejected"; readonly failure: ResourceFailure };

const RESOURCE_ID_PATTERN = /^(?:builtin|bestdori|official-music|workspace|user)\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/;

export function parseResourceId(value: unknown): ResourceResult<ResourceId> {
  if (typeof value !== "string" || !RESOURCE_ID_PATTERN.test(value) || value.includes("//")) {
    return rejected(
      "invalid-resource-id",
      "resources.contract.invalid-resource-id",
      "Resource IDs require one source-owned canonical identity and cannot contain empty path segments.",
    );
  }
  return accepted(value as ResourceId);
}

export function createResourceRef(value: unknown): ResourceResult<ResourceRef> {
  const parsed = parseResourceId(value);
  return parsed.status === "rejected"
    ? parsed
    : accepted(Object.freeze({ id: parsed.value }));
}

export function validateResourceLogicalPlacement(value: unknown): ResourceResult<ResourceLogicalPlacement> {
  if (
    value === null || typeof value !== "object" || Array.isArray(value)
  ) {
    return rejected(
      "invalid-resource-request",
      "resources.contract.invalid-logical-placement-shape",
      "Logical placement requires only provider, server, canonicalPath and identityClass.",
    );
  }
  const candidate = value as Partial<ResourceLogicalPlacement>;
  const classes: readonly ResourcePlacementIdentityClass[] = [
    "application-builtin", "provider-package", "provider-media", "user-media",
  ];
  if (
    typeof candidate.provider !== "string" || !safePlacementSegment(candidate.provider) ||
    !(candidate.server === null || (typeof candidate.server === "string" && safePlacementSegment(candidate.server))) ||
    typeof candidate.canonicalPath !== "string" || !safeCanonicalPath(candidate.canonicalPath) ||
    !classes.includes(candidate.identityClass as ResourcePlacementIdentityClass)
  ) {
    return rejected(
      "invalid-resource-request",
      "resources.contract.invalid-logical-placement-value",
      "Logical placement requires safe canonical product namespace segments and one known identity class.",
    );
  }
  return accepted(Object.freeze({
    provider: candidate.provider,
    server: candidate.server,
    canonicalPath: candidate.canonicalPath,
    identityClass: candidate.identityClass as ResourcePlacementIdentityClass,
  }));
}

export function resourceAccepted<T>(value: T): ResourceResult<T> {
  return accepted(value);
}

/** Starts the reconciliation failure that lists the workspace media whose stored file is missing or damaged. */
const WORKSPACE_MEDIA_UNAVAILABLE_PREFIX = "workspace-media-unavailable:";

/** The media a reconciliation failure reports as missing or damaged, or null for any other failure. */
export function unavailableWorkspaceMediaIds(failure: { readonly boundary: string }): readonly string[] | null {
  const at = failure.boundary.indexOf(WORKSPACE_MEDIA_UNAVAILABLE_PREFIX);
  if (at < 0) return null;
  return failure.boundary.slice(at + WORKSPACE_MEDIA_UNAVAILABLE_PREFIX.length).split(",").filter(id => id.length > 0);
}

export function resourceRejected<T>(
  code: ResourceFailureCode,
  capability: string,
  boundary: string,
  userMessage?: string,
  network?: DownloadFailureKind,
): ResourceResult<T> {
  return rejected(code, capability, boundary, userMessage, network);
}

function accepted<T>(value: T): ResourceResult<T> {
  return Object.freeze({ status: "accepted" as const, value });
}

function safePlacementSegment(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value) && value !== "." && value !== "..";
}

function safeCanonicalPath(value: string): boolean {
  if (value.length === 0 || value.startsWith("/") || value.includes("\\") || value.normalize("NFC") !== value) return false;
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
  for (const part of value.split("/")) {
    if (!safePlacementSegment(part) || reserved.test(part) || part.endsWith(".") || part.endsWith(" ")) return false;
  }
  return true;
}

function rejected<T>(
  code: ResourceFailureCode,
  capability: string,
  boundary: string,
  userMessage?: string,
  network?: DownloadFailureKind,
): ResourceResult<T> {
  return Object.freeze({
    status: "rejected" as const,
    failure: Object.freeze({ code, capability, boundary, ...(userMessage === undefined ? {} : { userMessage }),
      ...(network === undefined ? {} : { network }) }),
  });
}
