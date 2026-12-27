import type { DownloadFailureKind } from "../services/downloadError";
import { detectUserMediaType, hasCompatibleUserMediaMagic, normalizeMediaType } from "./userMediaFormat";
import { appLog, startOperation } from "../logging/applicationLogger";
import type {
  ApplicationResourceBackend,
  CustomCardInstallInput,
  CustomCardManifestEntry,
  ResourceCatalogProvider,
  ResourceInstallFile,
  ResourceObjectUrlFactory,
  StoredResourceRecord,
} from "./backend";
import {
  createResourceRef,
  resourceAccepted,
  validateResourceLogicalPlacement,
  resourceRejected,
  type ApplicationResourceDescriptor,
  type BuiltinResourceDescriptor,
  type NetworkResourceDescriptor,
  type ObservedIntegrity,
  type ResourceCatalogSnapshot,
  type ResourceConsumerLease,
  type StoredMovieFile,
  type ResourceDescriptor,
  type ResourceFileRecord,
  type ResourceLeaseFile,
  type ResourceLeaseId,
  type ResourceLogicalPlacement,
  type ResourceRef,
  type ResourceResult,
  type ResourceSnapshotId,
  type ResourceSnapshotReceipt,
  type UserMediaPurpose,
  type WorkspaceMediaProvenance,
} from "./contracts";
import {
  APPLICATION_RESOURCE_SLOTS,
  createEmptyApplicationResourceSelection,
  replaceApplicationResourceSelection,
  type ApplicationResourceSelection,
  type ApplicationResourceSlot,
  type ChartMediaResources,
} from "./selections";
import { observeResourceIntegrity } from "./sha256";
import { DEFAULT_DISPLAY_IMAGE_REF, DISPLAY_IMAGE_REF, managedUserImageDescriptor, type ManagedUserImagePurpose } from "./displayImage";

export interface BuiltinResourceRegistrationFile {
  readonly logicalPath: string;
  readonly mediaType: string;
  readonly integrity?: ObservedIntegrity;
  readonly bytes?: Uint8Array;
  readonly loadBytes?: () => Promise<Uint8Array>;
  /** The address the application build serves this file at, where it has one. */
  readonly sourceUrl?: string;
}

export interface BuiltinResourceRegistration {
  readonly id: string;
  readonly kind: BuiltinResourceDescriptor["kind"];
  readonly title: string;
  readonly sourceUrl: string;
  readonly logicalPlacement?: ResourceLogicalPlacement;
  readonly files: readonly BuiltinResourceRegistrationFile[];
}

interface RegisteredBuiltinResource {
  readonly descriptor: BuiltinResourceDescriptor & { readonly files: readonly ResourceFileRecord[] };
  readonly filesByPath: ReadonlyMap<string, ManagedBuiltinFile>;
}

export interface ResourceListQuery {
  readonly origin?: ApplicationResourceDescriptor["origin"];
  readonly kind?: ApplicationResourceDescriptor["kind"];
  readonly provider?: string;
  readonly family?: string;
}

export interface ImportUserMediaRequest {
  readonly purpose: UserMediaPurpose;
  readonly fileName: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface AdoptedLegacyChartMedia {
  readonly media: ChartMediaResources;
  readonly migratedActiveRefs: readonly ResourceRef[];
}

type SharedFileRead = { pending: Promise<Uint8Array>; owners: Set<ResourceLeaseId> };

export class ApplicationResourceManager {
  private readonly fileReads = new Map<string, SharedFileRead>();
  getDisplayImageRef(): ResourceRef {
    return this.installed.has(DISPLAY_IMAGE_REF.id) ? DISPLAY_IMAGE_REF : DEFAULT_DISPLAY_IMAGE_REF;
  }

  async setDisplayImage(bytes: Uint8Array): Promise<ResourceResult<ResourceDescriptor>> {
    return this.installUserImage("display-image", bytes);
  }

  hasInstalledRecord(ref: ResourceRef): boolean {
    return this.installed.has(ref.id);
  }

  getInstalledDescriptor(ref: ResourceRef): ApplicationResourceDescriptor | null {
    return this.installed.get(ref.id)?.descriptor ?? null;
  }

  async installUserImage(purpose: ManagedUserImagePurpose, bytes: Uint8Array): Promise<ResourceResult<ResourceDescriptor>> {
    const descriptor = managedUserImageDescriptor(purpose);
    const validated = validateChartMediaImport({ purpose: "cover", fileName: descriptor.fileName, mediaType: "image/png", bytes });
    if (validated.status === "rejected") return validated;
    const installed = await this.backend.installUserImage(purpose, {
      logicalPath: descriptor.fileName,
      mediaType: "image/png",
      bytes: validated.value.bytes,
    });
    if (installed.status === "rejected") return installed;
    this.installed.set(descriptor.ref.id, installed.value);
    appLog("info", "resources.user-image.replaced", { purpose, byteLength: bytes.byteLength });
    return resourceAccepted(installed.value.descriptor);
  }

  async installCustomCard(input: CustomCardInstallInput): Promise<ResourceResult<ApplicationResourceDescriptor>> {
    const installed = await this.backend.installCustomCard(input);
    if (installed.status === "rejected") return installed;
    this.installed.set(installed.value.descriptor.ref.id, installed.value);
    return resourceAccepted(installed.value.descriptor);
  }
  async readCustomCardManifests(): Promise<ResourceResult<readonly CustomCardManifestEntry[]>> {
    const initialized = await this.initialize();
    if (initialized.status === "rejected") return initialized;
    return this.backend.readCustomCardManifests();
  }
  readSkinThumbnail(key: string) { return this.backend.readSkinThumbnail(key); }
  writeSkinThumbnail(key: string, bytes: Uint8Array) { return this.backend.writeSkinThumbnail(key, bytes); }
  private readonly builtins = new Map<string, RegisteredBuiltinResource>();
  private readonly builtinInstalls = new Map<string, Promise<ResourceResult<ResourceDescriptor>>>();
  private readonly networkInstalls = new Map<string, Promise<ResourceResult<ResourceDescriptor>>>();
  private readonly installed = new Map<string, StoredResourceRecord>();
  private readonly providers = new Map<string, ResourceCatalogProvider>();
  private readonly activeCatalogs = new Map<string, ResourceCatalogSnapshot>();
  private readonly catalogRefreshes = new Map<string, Promise<ResourceResult<ResourceCatalogSnapshot>>>();
  private readonly registeredNetwork = new Map<string, NetworkResourceDescriptor>();
  private selection: ApplicationResourceSelection = createEmptyApplicationResourceSelection();
  private readonly builtinDocumentUrls = new Map<ApplicationResourceSlot, string>();
  private initialized = false;

  constructor(
    private readonly backend: ApplicationResourceBackend,
    private readonly objectUrls: ResourceObjectUrlFactory,
  ) {}

  async initialize(): Promise<ResourceResult<void>> {
    if (this.initialized) return resourceAccepted(undefined);
    const initialized = await this.backend.initialize();
    if (initialized.status === "rejected") return initialized;
    this.installed.clear();
    for (const record of initialized.value) this.installed.set(record.descriptor.ref.id, record);
    this.initialized = true;
    return resourceAccepted(undefined);
  }

  registerCatalogProvider(provider: ResourceCatalogProvider): ResourceResult<void> {
    if (
      provider === null || typeof provider !== "object" ||
      typeof provider.provider !== "string" || provider.provider.trim().length === 0 ||
      typeof provider.refresh !== "function" || typeof provider.install !== "function" ||
      this.providers.has(provider.provider)
    ) {
      return invalid("resources.manager.invalid-or-duplicate-provider");
    }
    this.providers.set(provider.provider, provider);
    return resourceAccepted(undefined);
  }

  async registerBuiltin(
    input: BuiltinResourceRegistration,
  ): Promise<ResourceResult<ResourceDescriptor>> {
    const reference = createResourceRef(input.id);
    if (reference.status === "rejected") return reference;
    if (!reference.value.id.startsWith("builtin/") || this.builtins.has(reference.value.id)) {
      return invalid("resources.manager.invalid-or-duplicate-builtin");
    }
    if (
      typeof input.title !== "string" || input.title.trim().length === 0 ||
      typeof input.sourceUrl !== "string" || input.sourceUrl.length === 0 ||
      !Array.isArray(input.files) || input.files.length === 0
    ) {
      return invalid("resources.manager.invalid-builtin-shape");
    }
    const prepared = await prepareFiles(input.files);
    if (prepared.status === "rejected") return prepared;
    const placement = validateResourceLogicalPlacement(
      input.logicalPlacement ?? builtinPlacementFor(reference.value.id),
    );
    if (placement.status === "rejected") return placement;
    const descriptor: RegisteredBuiltinResource["descriptor"] = Object.freeze({
      ref: reference.value,
      origin: "builtin" as const,
      kind: input.kind,
      title: input.title.trim(),
      availability: "builtin-ready" as const,
      files: prepared.value.records,
      catalogObservedAt: null,
      sourceUrl: input.sourceUrl,
      logicalPlacement: placement.value,
    });
    // Registration describes the shipped payload. Only a byte consumer needs
    // backend materialization; opening a window must not reinstall every asset.
    this.builtins.set(reference.value.id, Object.freeze({
      descriptor,
      filesByPath: prepared.value.filesByPath,
    }));
    return resourceAccepted(descriptor);
  }

  registerNetworkResource(
    descriptor: NetworkResourceDescriptor,
  ): ResourceResult<void> {
    if (
      descriptor.origin !== "network" ||
      !descriptor.ref.id.startsWith(`${descriptor.source.provider}/`) ||
      !this.providers.has(descriptor.source.provider)
    ) {
      return invalid("resources.manager.invalid-network-registration");
    }
    this.registeredNetwork.set(descriptor.ref.id, descriptor);
    return resourceAccepted(undefined);
  }

  getSelection(): ApplicationResourceSelection {
    return this.selection;
  }

  resolveBuiltinSlotUrl(slot: ApplicationResourceSlot): ResourceResult<string> {
    const url = this.builtinDocumentUrls.get(slot);
    return url === undefined
      ? invalid("resources.manager.builtin-slot-url-not-prepared")
      : resourceAccepted(url);
  }

  prepareBuiltinDocumentUrls(
    slots: readonly ApplicationResourceSlot[],
  ): ResourceResult<void> {
    if (slots.length === 0) return invalid("resources.manager.empty-builtin-document-slots");
    const urls = new Map<ApplicationResourceSlot, string>();
    for (const slot of slots) {
      const ref = this.selection[slot];
      const builtin = ref == null ? undefined : this.builtins.get(ref.id);
      if (builtin === undefined || urls.has(slot) || builtin.descriptor.files.length !== 1 ||
        !["image", "font"].includes(builtin.descriptor.kind)) {
        return invalid("resources.manager.invalid-builtin-document-slot");
      }
      // Fixed document assets are owned by the application build. The browser
      // reads its immutable URL directly; no CAS, IPC or temporary Blob copy.
      urls.set(slot, builtin.descriptor.sourceUrl);
    }
    for (const [slot, url] of urls) this.builtinDocumentUrls.set(slot, url);
    return resourceAccepted(undefined);
  }

  private async ensureBuiltinAvailable(builtin: RegisteredBuiltinResource): Promise<ResourceResult<ResourceDescriptor>> {
    const { descriptor } = builtin;
    const installed = this.installed.get(descriptor.ref.id);
    if (installed?.descriptor.origin === "builtin" &&
      installed.descriptor.kind === descriptor.kind &&
      sameResourceFiles(installed.files, descriptor.files)) {
      // This only reuses the installation. The backend still verifies persisted
      // bytes when creating/opening a snapshot and on each byte read.
      return resourceAccepted(descriptor);
    }
    let pending = this.builtinInstalls.get(descriptor.ref.id);
    if (pending === undefined) {
      pending = this.installBuiltin(builtin);
      this.builtinInstalls.set(descriptor.ref.id, pending);
    }
    try {
      return await pending;
    } finally {
      if (this.builtinInstalls.get(descriptor.ref.id) === pending) this.builtinInstalls.delete(descriptor.ref.id);
    }
  }

  private async installBuiltin(builtin: RegisteredBuiltinResource): Promise<ResourceResult<ResourceDescriptor>> {
    // Where the backend can read the application's own payload, it installs the files from there, checked
    // against the integrity registered for them; the page neither fetches nor sends them. A backend that
    // cannot (a development server serves the payload, not the application) leaves it to the path below.
    const assets = builtin.descriptor.files.map(record => {
      const owner = builtin.filesByPath.get(record.logicalPath);
      const assetPath = owner?.sourceUrl == null ? null : applicationAssetPath(owner.sourceUrl);
      return assetPath === null ? null
        : Object.freeze({ logicalPath: record.logicalPath, mediaType: record.mediaType, integrity: record.integrity, assetPath });
    });
    if (this.backend.installBuiltinResourceFromAssets !== undefined && assets.every(file => file !== null)) {
      const committed = await this.backend.installBuiltinResourceFromAssets({ descriptor: builtin.descriptor, files: assets });
      if (committed.status === "accepted") {
        this.installed.set(builtin.descriptor.ref.id, committed.value);
        return resourceAccepted(builtin.descriptor);
      }
    }
    const files: ResourceInstallFile[] = [];
    for (const record of builtin.descriptor.files) {
      const owner = builtin.filesByPath.get(record.logicalPath);
      if (owner === undefined) return integrityFailure("resources.manager.builtin-file-missing");
      const loaded = await owner.read();
      if (loaded.status === "rejected") return loaded;
      files.push(Object.freeze({ logicalPath: record.logicalPath, mediaType: record.mediaType, bytes: loaded.value }));
    }
    const committed = await this.backend.installBuiltinResource({ descriptor: builtin.descriptor, files });
    if (committed.status === "rejected") return committed;
    this.installed.set(builtin.descriptor.ref.id, committed.value);
    return resourceAccepted(builtin.descriptor);
  }

  replaceSelection(
    changes: Readonly<Partial<Record<ApplicationResourceSlot, ResourceRef | null>>>,
  ): ResourceResult<ApplicationResourceSelection> {
    for (const [slot, ref] of Object.entries(changes)) {
      if (!(APPLICATION_RESOURCE_SLOTS as readonly string[]).includes(slot)) {
        return invalid("resources.manager.unknown-selection-slot");
      }
      if (ref !== null && ref !== undefined && createResourceRef(ref.id).status === "rejected") {
        return invalid("resources.manager.invalid-selection-ref");
      }
    }
    this.selection = replaceApplicationResourceSelection(this.selection, changes);
    return resourceAccepted(this.selection);
  }

  async loadCachedCatalog(providerId: string): Promise<ResourceResult<ResourceCatalogSnapshot | null>> {
    const active = this.activeCatalogs.get(providerId);
    if (active !== undefined) return resourceAccepted(active);
    const cached = await this.backend.loadCatalogSnapshot(providerId);
    if (cached.status === "rejected") return cached;
    const refreshed = this.activeCatalogs.get(providerId);
    if (refreshed !== undefined) return resourceAccepted(refreshed);
    if (cached.value === null) return resourceAccepted(null);
    const available = freezeCatalog({ ...cached.value, freshness: "offline-cached" });
    this.activeCatalogs.set(providerId, available);
    return resourceAccepted(available);
  }

  async isLocallyAvailable(ref: ResourceRef): Promise<boolean> {
    if (this.builtins.has(ref.id) || this.installed.has(ref.id)) return true;
    const existing = await this.backend.readRecord(ref);
    if (existing.status === "accepted") {
      this.installed.set(ref.id, existing.value);
      return true;
    }
    return false;
  }

  async prepareCatalogForRefs(
    providerId: string,
    refs: readonly ResourceRef[],
  ): Promise<ResourceResult<void>> {
    const prefix = `${providerId}/`;
    const seen = new Set<string>();
    const networkRefs: ResourceRef[] = [];
    for (const ref of refs) {
      if (!ref.id.startsWith(prefix) || seen.has(ref.id)) continue;
      seen.add(ref.id);
      networkRefs.push(ref);
    }
    if (networkRefs.length === 0) return resourceAccepted(undefined);
    const availability = await Promise.all(networkRefs.map(ref => this.isLocallyAvailable(ref)));
    if (availability.every(Boolean)) {
      await this.loadCachedCatalog(providerId);
      return resourceAccepted(undefined);
    }
    const prepared = await this.prepareCatalog(providerId);
    return prepared.status === "rejected" ? prepared : resourceAccepted(undefined);
  }

  async prepareCatalog(providerId: string): Promise<ResourceResult<ResourceCatalogSnapshot>> {
    if (!this.providers.has(providerId)) return this.refreshCatalog(providerId);
    const active = this.activeCatalogs.get(providerId);
    if (active !== undefined) return resourceAccepted(active);
    const cached = await this.backend.loadCatalogSnapshot(providerId);
    if (cached.status === "rejected") return cached;
    // A concurrent explicit refresh may have published while storage was read.
    const refreshed = this.activeCatalogs.get(providerId);
    if (refreshed !== undefined) return resourceAccepted(refreshed);
    if (cached.value === null) return this.refreshCatalog(providerId);
    const available = freezeCatalog({ ...cached.value, freshness: "offline-cached" });
    this.activeCatalogs.set(providerId, available);
    return resourceAccepted(available);
  }

  refreshCatalog(providerId: string): Promise<ResourceResult<ResourceCatalogSnapshot>> {
    const existing = this.catalogRefreshes.get(providerId);
    if (existing !== undefined) return existing;
    // Bootstrap and the simulator launch can request the same refresh together.
    // Share only the in-flight transaction; later requests still refresh normally.
    const pending = this.refreshCatalogOnce(providerId).finally(() => {
      this.catalogRefreshes.delete(providerId);
    });
    this.catalogRefreshes.set(providerId, pending);
    return pending;
  }

  private async refreshCatalogOnce(providerId: string): Promise<ResourceResult<ResourceCatalogSnapshot>> {
    const provider = this.providers.get(providerId);
    if (provider === undefined) return invalid("resources.manager.unknown-catalog-provider");
    const cached = await this.backend.loadCatalogSnapshot(providerId);
    if (cached.status === "rejected") return cached;
    const finish = startOperation("resources.catalog.refresh", { provider: providerId, cachedCount: cached.value?.resources.length ?? 0 });
    const refreshed = await provider.refresh(cached.value);
    finish(refreshed.status === "rejected" ? refreshed.failure : undefined, refreshed.status === "accepted"
      ? { count: refreshed.value.resources.length, freshness: refreshed.value.freshness, observedAt: refreshed.value.observedAt } : { fallbackAvailable: cached.value !== null });
    if (refreshed.status === "accepted") {
      const committed = await this.backend.commitCatalogSnapshot(refreshed.value);
      if (committed.status === "rejected") return committed;
      this.activeCatalogs.set(providerId, refreshed.value);
      return refreshed;
    }
    if (cached.value === null) return refreshed;
    appLog("warn", "resources.catalog.fallback", { provider: providerId, observedAt: cached.value.observedAt, count: cached.value.resources.length });
    const offline = freezeCatalog({
      ...cached.value,
      freshness: "offline-cached",
      refreshFailures: Object.freeze({ "*": refreshed.failure.boundary }),
      refreshFailureKinds: Object.freeze<Record<string, DownloadFailureKind>>(
        refreshed.failure.network === undefined ? {} : { "*": refreshed.failure.network }),
      resources: cached.value.resources.map((resource) => Object.freeze({
        ...resource,
        availability: this.installed.has(resource.ref.id) ? "offline-cached" as const : "unavailable" as const,
      })),
    });
    this.activeCatalogs.set(providerId, offline);
    return resourceAccepted(offline);
  }

  async listResources(query: ResourceListQuery = {}): Promise<ResourceResult<readonly ApplicationResourceDescriptor[]>> {
    const initialized = await this.initialize();
    if (initialized.status === "rejected") return initialized;
    const merged = new Map<string, ApplicationResourceDescriptor>();
    for (const builtin of this.builtins.values()) merged.set(builtin.descriptor.ref.id, builtin.descriptor);
    for (const catalog of this.activeCatalogs.values()) {
      for (const descriptor of catalog.resources) merged.set(descriptor.ref.id, descriptor);
    }
    for (const descriptor of this.registeredNetwork.values()) merged.set(descriptor.ref.id, descriptor);
    for (const record of this.installed.values()) merged.set(record.descriptor.ref.id, record.descriptor);
    const resources = Array.from(merged.values()).filter((descriptor) => {
      if (query.origin !== undefined && descriptor.origin !== query.origin) return false;
      if (query.kind !== undefined && descriptor.kind !== query.kind) return false;
      if (query.provider !== undefined && (descriptor.origin !== "network" || descriptor.source.provider !== query.provider)) {
        return false;
      }
      if (query.family !== undefined && (descriptor.origin !== "network" || descriptor.source.family !== query.family)) {
        return false;
      }
      return true;
    });
    resources.sort((a, b) => a.title.localeCompare(b.title) || a.ref.id.localeCompare(b.ref.id));
    return resourceAccepted(Object.freeze(resources));
  }

  async ensureAvailable(
    ref: ResourceRef,
    options: { readonly refresh?: boolean } = {},
  ): Promise<ResourceResult<ResourceDescriptor>> {
    const key = `${ref.id}:${options.refresh === true ? "refresh" : "cached"}`;
    const pending = this.networkInstalls.get(key);
    if (pending) return pending;
    const finish = startOperation("resources.ensure", { resourceId: ref.id, refresh: options.refresh === true });
    const operation = this.ensureResourceAvailable(ref, options).then(result => {
      finish(result.status === "rejected" ? result.failure : undefined); return result;
    }, error => { finish(error); throw error; });
    this.networkInstalls.set(key, operation);
    try { return await operation; }
    finally { if (this.networkInstalls.get(key) === operation) this.networkInstalls.delete(key); }
  }

  private async ensureResourceAvailable(
    ref: ResourceRef,
    options: { readonly refresh?: boolean },
  ): Promise<ResourceResult<ResourceDescriptor>> {
    const builtin = this.builtins.get(ref.id);
    if (builtin !== undefined) return this.ensureBuiltinAvailable(builtin);
    let repairDescriptor: NetworkResourceDescriptor | null = null;
    if (options.refresh !== true) {
      const cached = this.installed.get(ref.id);
      const existing = cached ? resourceAccepted(cached) : await this.backend.readRecord(ref);
      if (existing.status === "accepted") {
        const stored = existing.value.descriptor;
        const current = this.findNetworkDescriptor(ref.id);
        const sourceChanged = stored.origin === "network" && current !== null &&
          (stored.source.manifestUrl !== current.source.manifestUrl ||
            stored.source.assetBaseUrl !== current.source.assetBaseUrl);
        const owner = stored.origin === "network" ? this.providers.get(stored.source.provider) : undefined;
        const validateCache = owner?.validateCachedPackageFiles ?? owner?.validatePackageFiles;
        const structure = stored.origin === "network"
          ? validateCache?.call(owner, stored, existing.value.files.map(file => file.logicalPath)) : undefined;
        const incomplete = structure?.status === "rejected";
        if (!sourceChanged && !incomplete) {
          this.installed.set(ref.id, existing.value);
          appLog("info", "resources.cache.hit", { resourceId: ref.id, revision: existing.value.revision });
          return resourceAccepted(stored);
        }
        // The logical ID can survive a corrected provider route. Replace the old
        // package only after the complete new source has installed successfully.
        if (incomplete && stored.origin === "network") repairDescriptor = stored;
        appLog("info", incomplete ? "resources.cache.incomplete-repair" : "resources.cache.source-changed", {
          resourceId: ref.id, revision: existing.value.revision,
          previousSource: stored.origin === "network" ? stored.source : undefined,
          source: current?.source,
          ...(incomplete ? { failure: structure.failure } : {}),
        });
      } else {
        // The record may be valid while a content-addressed file is missing or corrupt.
        // Retain its known download source even when no catalog is loaded yet.
        const known = this.installed.get(ref.id)?.descriptor;
        if (known?.origin === "network") {
          repairDescriptor = known;
          appLog("warn", "resources.cache.integrity-repair", { resourceId: ref.id, failure: existing.failure });
        }
      }
    }
    let descriptor = this.findNetworkDescriptor(ref.id) ?? repairDescriptor;
    const providerId = ref.id.split("/", 1)[0];
    if (descriptor === null && this.activeCatalogs.get(providerId)?.freshness === "offline-cached") {
      // A cached directory can serve startup immediately, but cannot disprove
      // the existence of a newly selected package. Resolve that miss once.
      const refreshed = await this.refreshCatalog(providerId);
      if (refreshed.status === "rejected") return refreshed;
      descriptor = this.findNetworkDescriptor(ref.id);
    }
    if (descriptor === null) {
      const catalog = this.activeCatalogs.get(providerId);
      const server = ref.id.split("/")[1] ?? "";
      const catalogPath = ref.id.slice(providerId.length + 1);
      const [refreshPrefix, refreshFailure] = Object.entries(catalog?.refreshFailures ?? {})
        .filter(([prefix]) => prefix === "*" || catalogPath === prefix || catalogPath.startsWith(`${prefix}/`))
        .sort(([a], [b]) => b.length - a.length)[0] ?? [];
      if (refreshPrefix !== undefined && refreshFailure) {
        appLog("error", "resources.catalog.unresolved", { resourceId: ref.id, server, refreshFailure });
        return resourceRejected("catalog-unavailable", "resources.manager.catalog-refresh-unresolved",
          `Cannot resolve ${ref.id}: its catalog could not be refreshed and no cached identity exists. ${refreshFailure}`,
          undefined, catalog?.refreshFailureKinds?.[refreshPrefix]);
      }
      appLog("error", "resources.catalog.miss", { resourceId: ref.id, provider: providerId,
        freshness: catalog?.freshness ?? "not-loaded", observedAt: catalog?.observedAt, count: catalog?.resources.length ?? 0 });
      return resourceRejected(
        "resource-unavailable",
        "resources.manager.resource-not-catalogued",
        `No installed or catalogued resource: ${ref.id}; catalog=${this.activeCatalogs.get(providerId)?.freshness ?? "not-loaded"}.`,
      );
    }
    if (descriptor.source.family.startsWith("media-")) {
      return resourceRejected(
        "invalid-resource-request",
        "resources.manager.chart-media-requires-workspace",
        "Chart media must be materialized in the recoverable current-session workspace rather than installed as a global provider record.",
      );
    }
    const provider = this.providers.get(descriptor.source.provider);
    if (provider === undefined) return invalid("resources.manager.network-provider-missing");
    const installed = await provider.install(descriptor);
    if (installed.status === "rejected") return installed;
    const committed = await this.backend.installNetworkResource(installed.value);
    if (committed.status === "rejected") return committed;
    this.installed.set(ref.id, committed.value);
    return resourceAccepted(committed.value.descriptor);
  }

  async importWorkspaceMedia(
    input: ImportUserMediaRequest & { readonly provenance?: WorkspaceMediaProvenance },
  ): Promise<ResourceResult<ResourceDescriptor>> {
    const validated = validateChartMediaImport(input);
    if (validated.status === "rejected") return validated;
    const provenance = input.provenance ?? Object.freeze({ kind: "user-upload" as const });
    if (provenance.kind === "network" && !provenance.sourceRef.id.startsWith("bestdori/")) {
      return invalid("resources.manager.invalid-workspace-network-provenance");
    }
    const imported = await this.backend.importWorkspaceMedia({ ...validated.value, provenance });
    return imported.status === "rejected"
      ? imported
      : resourceAccepted(imported.value.descriptor);
  }

  async materializeNetworkMediaInWorkspace(
    descriptor: NetworkResourceDescriptor,
    purpose: UserMediaPurpose,
  ): Promise<ResourceResult<ResourceDescriptor>> {
    if (
      descriptor.origin !== "network" || descriptor.source.family !== `media-${purpose}` ||
      !descriptor.ref.id.startsWith(`${descriptor.source.provider}/`)
    ) return invalid("resources.manager.invalid-workspace-network-media");
    const provider = this.providers.get(descriptor.source.provider);
    if (provider === undefined) return invalid("resources.manager.network-provider-missing");
    const installed = await provider.install(descriptor);
    if (installed.status === "rejected") return installed;
    if (installed.value.files.length !== 1) {
      return invalid("resources.manager.workspace-network-media-file-count");
    }
    const file = installed.value.files[0]!;
    const provenance = Object.freeze({ kind: "network" as const, sourceRef: descriptor.ref });
    // Media the platform downloaded into its store is imported from there, where its content is checked.
    if (!("bytes" in file)) {
      if (this.backend.importStagedWorkspaceMedia === undefined) return invalid("resources.manager.workspace-network-media-staged");
      const imported = await this.backend.importStagedWorkspaceMedia({
        purpose, fileName: file.logicalPath, stagedToken: file.stagedToken, provenance });
      return imported.status === "rejected" ? imported : resourceAccepted(imported.value.descriptor);
    }
    // Media that comes back as bytes: the workspace import validates them here before storing them.
    return this.importWorkspaceMedia({
      purpose,
      fileName: file.logicalPath,
      mediaType: file.mediaType,
      bytes: file.bytes,
      provenance,
    });
  }

  async reconcileCurrentChartMedia(media: ChartMediaResources): Promise<ResourceResult<void>> {
    const refs: ResourceRef[] = [];
    const seen = new Set<string>();
    for (const ref of Object.values(media)) {
      if (ref === null || !ref.id.startsWith("workspace/")) continue;
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      refs.push(ref);
    }
    return this.backend.reconcileWorkspaceMedia(Object.freeze(refs));
  }

  async adoptLegacyChartMedia(
    media: ChartMediaResources,
  ): Promise<ResourceResult<AdoptedLegacyChartMedia>> {
    const migratedActiveRefs: ResourceRef[] = [];
    const output: Record<keyof ChartMediaResources, ResourceRef | null> = {
      bgm: null,
      cover: null,
      mv: null,
      illustBackground: null,
    };
    const purposes: Readonly<Record<keyof ChartMediaResources, UserMediaPurpose>> = Object.freeze({
      bgm: "bgm",
      cover: "cover",
      mv: "mv",
      illustBackground: "illust-background",
    });
    for (const key of Object.keys(output) as Array<keyof ChartMediaResources>) {
      const ref = media[key];
      if (ref === null || ref.id.startsWith("workspace/") || ref.id.startsWith("builtin/")) {
        output[key] = ref;
        continue;
      }
      if (
        key === "illustBackground" && ref.id.startsWith("bestdori/") &&
        ref.id.includes("/ingameskin/bgskin/")
      ) {
        // A legacy stage backdrop could name a stage skin; the custom
        // background is an uploaded image, and the stage skin is the default.
        output[key] = null;
        continue;
      }
      if (!ref.id.startsWith("user/media/") && !ref.id.startsWith("bestdori/")) {
        return invalid("resources.manager.legacy-chart-media-scope");
      }
      const purpose = purposes[key];
      let record = await this.backend.readRecord(ref);
      if (record.status === "rejected" && ref.id.startsWith("bestdori/")) {
        let descriptor = this.findNetworkDescriptor(ref.id);
        if (descriptor === null) {
          const refreshed = await this.refreshCatalog("bestdori");
          if (refreshed.status === "rejected") return refreshed;
          descriptor = this.findNetworkDescriptor(ref.id);
        }
        if (descriptor === null) {
          return resourceRejected(
            "resource-unavailable",
            "resources.manager.legacy-network-media-unavailable",
            "Legacy chart media has neither committed bytes nor one current provider descriptor; it cannot be aliased or defaulted.",
          );
        }
        const materialized = await this.materializeNetworkMediaInWorkspace(descriptor, purpose);
        if (materialized.status === "rejected") return materialized;
        output[key] = materialized.value.ref;
        migratedActiveRefs.push(ref);
        continue;
      }
      if (record.status === "rejected") return record;
      if (record.value.files.length !== 1) return invalid("resources.manager.legacy-chart-media-file-count");
      const receipt = await this.createSnapshotFromRefs({ "legacy-chart-media": ref });
      if (receipt.status === "rejected") return receipt;
      const lease = await this.acquireSnapshot(receipt.value.snapshotId);
      if (lease.status === "rejected") return lease;
      try {
        const file = lease.value.listFiles("legacy-chart-media")[0]!;
        const bytes = await lease.value.readBytes("legacy-chart-media", file.logicalPath);
        const imported = await this.importWorkspaceMedia({
          purpose,
          fileName: record.value.descriptor.origin === "user"
            ? record.value.descriptor.fileName
            : file.logicalPath,
          mediaType: file.mediaType,
          bytes,
          provenance: ref.id.startsWith("bestdori/")
            ? Object.freeze({ kind: "network" as const, sourceRef: ref })
            : Object.freeze({ kind: "user-upload" as const }),
        });
        if (imported.status === "rejected") return imported;
        output[key] = imported.value.ref;
        migratedActiveRefs.push(ref);
      } finally {
        await lease.value.release();
      }
    }
    return resourceAccepted(Object.freeze({
      media: Object.freeze(output) as ChartMediaResources,
      migratedActiveRefs: Object.freeze(migratedActiveRefs),
    }));
  }

  finalizeLegacyMediaMigration(migratedActiveRefs: readonly ResourceRef[]) {
    return this.backend.finalizeLegacyMediaMigration(migratedActiveRefs);
  }

  async createSnapshot(
    requiredSlots: readonly ApplicationResourceSlot[],
  ): Promise<ResourceResult<ResourceSnapshotReceipt>> {
    if (requiredSlots.length === 0) {
      return invalid("resources.manager.empty-snapshot-request");
    }
    const slots: Record<string, ResourceRef> = {};
    const seen = new Set<string>();
    for (const slot of requiredSlots) {
      if (seen.has(slot) || !(APPLICATION_RESOURCE_SLOTS as readonly string[]).includes(slot)) {
        return invalid("resources.manager.invalid-or-duplicate-snapshot-slot");
      }
      seen.add(slot);
      const ref = this.selection[slot];
      if (ref === null) {
        return resourceRejected(
          "resource-unavailable",
          "resources.manager.unselected-required-slot",
          `The main program has not selected required resource slot ${slot}.`,
        );
      }
      const available = await this.ensureAvailable(ref);
      if (available.status === "rejected") {
        appLog("error", "resources.snapshot.slot.failed", { slot, resourceId: ref.id, failure: available.failure });
        return resourceRejected(available.failure.code, available.failure.capability, `${slot}: ${available.failure.boundary}`, available.failure.userMessage,
          available.failure.network);
      }
      slots[slot] = ref;
    }
    return this.createSnapshotFromRefs(Object.freeze(slots));
  }

  async createSnapshotFromRefs(
    bindings: Readonly<Record<string, ResourceRef>>,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<ResourceResult<ResourceSnapshotReceipt>> {
    const entries = Object.entries(bindings);
    if (entries.length === 0) return invalid("resources.manager.empty-explicit-snapshot-request");
    if (entries.some(([slot, ref]) => !safeSemanticSlot(slot) || createResourceRef(ref?.id).status === "rejected")) {
      return invalid("resources.manager.invalid-explicit-snapshot-binding");
    }
    const slots: Record<string, ResourceRef> = {};
    // Prepare each resource once even when several slots share it. Keep the
    // snapshot atomic, but do not serialize thousands of independent cache reads.
    const unique = [...new Map(entries.map(entry => [entry[1].id, entry])).values()];
    const total = unique.length;
    let cursor = 0, completed = 0;
    let failure: ResourceResult<ResourceSnapshotReceipt> | undefined;
    let thrown: unknown, hasThrown = false;
    onProgress?.(0, total);
    await Promise.all(Array.from({ length: Math.min(4, total) }, async () => {
      while (!failure && !hasThrown && cursor < total) {
        const [slot, ref] = unique[cursor++]!;
        try {
          const available = await this.ensureAvailable(ref);
          if (available.status === "rejected") {
            appLog("error", "resources.snapshot.slot.failed", { slot, resourceId: ref.id, failure: available.failure });
            failure ??= resourceRejected(available.failure.code, available.failure.capability, `${slot}: ${available.failure.boundary}`, available.failure.userMessage,
          available.failure.network);
          } else if (!failure && !hasThrown) onProgress?.(++completed, total);
        } catch (error) { if (!hasThrown) thrown = error; hasThrown = true; }
      }
    }));
    if (hasThrown) throw thrown;
    if (failure) return failure;
    for (const [slot, ref] of entries) slots[slot] = ref;
    const created = await this.backend.createSnapshot(Object.freeze(slots));
    return created.status === "rejected" ? created : resourceAccepted(Object.freeze({
      snapshotId: created.value.snapshotId,
      slots: created.value.slots,
      revisions: created.value.revisions,
      filesBySlot: created.value.filesBySlot,
    }));
  }

  async acquireSnapshot(
    snapshotId: ResourceSnapshotId,
  ): Promise<ResourceResult<ResourceConsumerLease>> {
    const opened = await this.backend.openSnapshot(snapshotId);
    if (opened.status === "rejected") return opened;
    return resourceAccepted(new ManagedResourceConsumerLease(
      opened.value.snapshotId,
      opened.value.slots,
      opened.value.revisions,
      opened.value.filesBySlot,
      this.backend,
      this.objectUrls,
      this.fileReads,
    ));
  }

  async verify(ref: ResourceRef): Promise<ResourceResult<ResourceDescriptor>> {
    const builtin = this.builtins.get(ref.id);
    if (builtin !== undefined) {
      const available = await this.ensureBuiltinAvailable(builtin);
      if (available.status === "rejected") {
        appLog("error", "resources.verify.failed", { resourceId: ref.id, failure: available.failure });
        return available;
      }
    }
    return this.backend.verify(ref);
  }

  async remove(ref: ResourceRef): Promise<ResourceResult<void>> {
    if (this.builtins.has(ref.id)) return invalid("resources.manager.cannot-remove-builtin");
    const removed = await this.backend.remove(ref);
    if (removed.status === "accepted") this.installed.delete(ref.id);
    return removed;
  }

  collectGarbage(): Promise<ResourceResult<void>> {
    return this.backend.collectGarbage();
  }

  private findNetworkDescriptor(id: string): NetworkResourceDescriptor | null {
    const registered = this.registeredNetwork.get(id);
    if (registered !== undefined) return registered;
    for (const catalog of this.activeCatalogs.values()) {
      const descriptor = catalog.resources.find((candidate) => candidate.ref.id === id);
      if (descriptor !== undefined) return descriptor;
    }
    return null;
  }
}

class ManagedResourceConsumerLease implements ResourceConsumerLease {
  readonly leaseId: ResourceLeaseId;
  private released = false;
  private readonly urls = new Map<string, string>();
  private readonly readKeys = new Set<string>();
  private readonly pendingUrls = new Map<string, Promise<string>>();

  constructor(
    readonly snapshotId: ResourceSnapshotId,
    readonly slots: Readonly<Record<string, ResourceRef>>,
    readonly revisions: Readonly<Record<string, string>>,
    private readonly filesBySlot: Readonly<Record<string, readonly ResourceFileRecord[]>>,
    private readonly backend: ApplicationResourceBackend,
    private readonly objectUrls: ResourceObjectUrlFactory,
    private readonly reads: Map<string, SharedFileRead>,
  ) {
    this.leaseId = `lease/${snapshotId.slice("snapshot/".length)}-${nextLeaseIdentity++}` as ResourceLeaseId;
  }

  listFiles(slot: string): readonly ResourceLeaseFile[] {
    if (this.released) return Object.freeze([]);
    return this.filesBySlot[slot] ?? Object.freeze([]);
  }

  async readBytes(slot: string, logicalPath: string): Promise<Uint8Array> {
    this.assertOpen();
    const ref = this.slots[slot];
    if (ref === undefined) throw new Error(`resource slot is not leased: ${slot}`);
    const file = this.listFiles(slot).find(candidate => candidate.logicalPath === logicalPath);
    if (!file) throw new Error(`resource file metadata is not leased: ${slot}/${logicalPath}`);
    const key = `${ref.id}\u0000${this.revisions[slot]}\u0000${logicalPath}`;
    let shared = this.reads.get(key);
    if (!shared) {
      const pending = this.backend.readSnapshotFile(this.snapshotId, slot, logicalPath).then(read => {
        if (read.status === "rejected") throw new Error(`${read.failure.capability}: ${read.failure.boundary}`);
        return read.value;
      });
      shared = { pending, owners: new Set() };
      this.reads.set(key, shared);
      const entry = shared;
      void pending.catch(() => { if (this.reads.get(key) === entry) this.reads.delete(key); });
    }
    shared.owners.add(this.leaseId);
    this.readKeys.add(key);
    const bytes = await shared.pending;
    this.assertOpen();
    return Uint8Array.from(bytes);
  }

  async readStoredMovie(slot: string, logicalPath: string): Promise<StoredMovieFile | null> {
    this.assertOpen();
    const file = this.listFiles(slot).find(candidate => candidate.logicalPath === logicalPath);
    if (!file) throw new Error(`resource file metadata is not leased: ${slot}/${logicalPath}`);
    if (!this.backend.readSnapshotFileBlob || !this.backend.inspectSnapshotMovie) return null;
    const [blob, container] = await Promise.all([
      this.backend.readSnapshotFileBlob(this.snapshotId, slot, logicalPath, file.mediaType),
      this.backend.inspectSnapshotMovie(this.snapshotId, slot, logicalPath),
    ]);
    this.assertOpen();
    if (blob.status === "rejected" || container.status === "rejected") {
      // The bytes can still be read the ordinary way.
      appLog("warn", "resources.snapshot.stored-movie-unavailable", { slot,
        failure: blob.status === "rejected" ? blob.failure : container.status === "rejected" ? container.failure : undefined });
      return null;
    }
    return Object.freeze({ blob: blob.value, container: container.value });
  }

  async openObjectUrl(slot: string, logicalPath: string): Promise<string> {
    this.assertOpen();
    const key = `${this.slots[slot]?.id}\u0000${this.revisions[slot]}\u0000${logicalPath}`;
    const existing = this.urls.get(key);
    if (existing !== undefined) return existing;
    const file = this.listFiles(slot).find(candidate => candidate.logicalPath === logicalPath);
    if (!file) throw new Error(`resource file metadata is not leased: ${slot}/${logicalPath}`);
    let pending = this.pendingUrls.get(key);
    if (!pending) {
      pending = this.openStoredVideoUrl(slot, file).then(async stored => {
        if (stored !== null) return stored;
        const bytes = await this.readBytes(slot, logicalPath);
        this.assertOpen();
        return this.objectUrls.create(bytes, file.mediaType);
      }).then(url => {
        this.urls.set(key, url);
        return url;
      });
      this.pendingUrls.set(key, pending);
      void pending.finally(() => { if (this.pendingUrls.get(key) === pending) this.pendingUrls.delete(key); }).catch(() => {});
    }
    return pending;
  }

  /**
   * An address for a video file whose data the platform assembled as a Blob outside the page's memory: a video
   * element plays from it, and nothing here needs a whole movie as bytes. Null where that cannot be done.
   */
  private async openStoredVideoUrl(slot: string, file: ResourceLeaseFile): Promise<string | null> {
    if (!file.mediaType.startsWith("video/") || !this.backend.readSnapshotFileBlob || !this.objectUrls.createFromBlob) return null;
    const blob = await this.backend.readSnapshotFileBlob(this.snapshotId, slot, file.logicalPath, file.mediaType);
    this.assertOpen();
    if (blob.status === "rejected" || blob.value.size !== file.integrity.byteLength) {
      // The bytes can still be read the ordinary way.
      appLog("warn", "resources.snapshot.stored-video-url-unavailable", { slot,
        failure: blob.status === "rejected" ? blob.failure : "length differs from the record" });
      return null;
    }
    return this.objectUrls.createFromBlob(blob.value);
  }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    for (const url of this.urls.values()) this.objectUrls.revoke(url);
    this.urls.clear();
    for (const key of this.readKeys) {
      const shared = this.reads.get(key);
      shared?.owners.delete(this.leaseId);
      if (shared?.owners.size === 0) this.reads.delete(key);
    }
    this.readKeys.clear();
    this.pendingUrls.clear();
    const released = await this.backend.releaseSnapshot(this.snapshotId);
    if (released.status === "rejected") {
      throw new Error(`${released.failure.capability}: ${released.failure.boundary}`);
    }
  }

  private assertOpen(): void {
    if (this.released) throw new Error("resource lease is closed");
  }
}

let nextLeaseIdentity = 1;

function sameResourceFiles(left: readonly ResourceFileRecord[], right: readonly ResourceFileRecord[]): boolean {
  if (left.length !== right.length) return false;
  const byPath = new Map(left.map((file) => [file.logicalPath, file]));
  if (byPath.size !== right.length) return false;
  return right.every((file) => {
    const stored = byPath.get(file.logicalPath);
    return stored?.mediaType === file.mediaType && stored.integrity.byteLength === file.integrity.byteLength &&
      stored.integrity.sha256.toUpperCase() === file.integrity.sha256.toUpperCase();
  });
}

/** The path of an address inside the application's own payload, or null for any other address. */
function applicationAssetPath(url: string): string | null {
  if (typeof location === "undefined") return null;
  try {
    const parsed = new URL(url, location.href);
    return parsed.origin === location.origin && parsed.pathname.length > 1 ? parsed.pathname : null;
  } catch { return null; }
}

async function prepareFiles(
  files: readonly BuiltinResourceRegistrationFile[],
): Promise<ResourceResult<{
  readonly records: readonly ResourceFileRecord[];
  readonly filesByPath: ReadonlyMap<string, ManagedBuiltinFile>;
}>> {
  const records: ResourceFileRecord[] = [];
  const filesByPath = new Map<string, ManagedBuiltinFile>();
  for (const file of files) {
    if (
      typeof file.logicalPath !== "string" || file.logicalPath.length === 0 ||
      file.logicalPath.includes("\\") || file.logicalPath.split("/").some((part) => part.length === 0 || part === "." || part === "..") ||
      filesByPath.has(file.logicalPath) || typeof file.mediaType !== "string" || file.mediaType.trim().length === 0 ||
      (file.bytes === undefined && (file.integrity === undefined || file.loadBytes === undefined))
    ) {
      return invalid("resources.manager.invalid-builtin-file");
    }
    let integrity = file.integrity;
    if (file.bytes !== undefined) {
      const observed = await observeResourceIntegrity(file.bytes);
      if (observed.status === "rejected") return observed;
      if (integrity !== undefined && (
        integrity.byteLength !== observed.value.byteLength || integrity.sha256 !== observed.value.sha256
      )) return integrityFailure("resources.manager.builtin-registration-integrity");
      integrity = observed.value;
    }
    if (integrity === undefined) return invalid("resources.manager.builtin-integrity-missing");
    const record = Object.freeze({
      logicalPath: file.logicalPath,
      mediaType: file.mediaType.trim().toLowerCase(),
      integrity,
    });
    records.push(record);
    filesByPath.set(file.logicalPath, new ManagedBuiltinFile(
      record,
      file.bytes === undefined ? null : Uint8Array.from(file.bytes),
      file.loadBytes ?? null,
      file.sourceUrl ?? null,
    ));
  }
  return records.length === 0
    ? invalid("resources.manager.empty-builtin-files")
    : resourceAccepted(Object.freeze({ records: Object.freeze(records), filesByPath }));
}

class ManagedBuiltinFile {
  private bytes: Uint8Array | null;
  private pending: Promise<ResourceResult<Uint8Array>> | null = null;

  constructor(
    readonly record: ResourceFileRecord,
    initialBytes: Uint8Array | null,
    private readonly loadBytes: (() => Promise<Uint8Array>) | null,
    readonly sourceUrl: string | null,
  ) {
    this.bytes = initialBytes;
  }

  async read(): Promise<ResourceResult<Uint8Array>> {
    if (this.bytes !== null) return resourceAccepted(Uint8Array.from(this.bytes));
    if (this.loadBytes === null) return integrityFailure("resources.manager.builtin-loader-missing");
    this.pending ??= this.load();
    const loaded = await this.pending;
    if (loaded.status === "accepted") this.bytes = Uint8Array.from(loaded.value);
    else this.pending = null;
    return loaded.status === "rejected" ? loaded : resourceAccepted(Uint8Array.from(loaded.value));
  }

  private async load(): Promise<ResourceResult<Uint8Array>> {
    let bytes: Uint8Array;
    try {
      bytes = await this.loadBytes!();
    } catch {
      return resourceRejected(
        "resource-unavailable",
        "resources.manager.builtin-load-failed",
        "The selected builtin resource could not be read from the application payload.",
      );
    }
    return resourceAccepted(Uint8Array.from(bytes));
  }
}

function validateChartMediaImport(
  input: ImportUserMediaRequest,
): ResourceResult<ImportUserMediaRequest> {
  const expectedMediaPrefix = input.purpose === "bgm"
    ? "audio/"
    : input.purpose === "mv"
      ? "video/"
      : "image/";
  const mediaType = normalizeMediaType(input.mediaType);
  if (
    !(["bgm", "cover", "mv", "illust-background"] as readonly string[]).includes(input.purpose) ||
    typeof input.fileName !== "string" || input.fileName.trim().length === 0 ||
    mediaType === null || !mediaType.startsWith(expectedMediaPrefix) ||
    !(input.bytes instanceof Uint8Array) || input.bytes.byteLength <= 0 ||
    !hasCompatibleUserMediaMagic(input.purpose, mediaType, input.bytes)
  ) {
    const context = {
      purpose: input.purpose,
      declaredMediaType: mediaType,
      detectedMediaType: input.bytes instanceof Uint8Array ? detectUserMediaType(input.bytes) : null,
      byteLength: input.bytes instanceof Uint8Array ? input.bytes.byteLength : null,
      hasFileName: typeof input.fileName === "string" && input.fileName.trim().length > 0,
    };
    appLog("warn", "resources.media.validation-failed", context);
    return resourceRejected(
      "invalid-resource-request",
      "resources.manager.invalid-user-media-bytes",
      `Media validation failed: purpose=${context.purpose}, declared=${context.declaredMediaType ?? "unknown"}, detected=${context.detectedMediaType ?? "unknown"}, bytes=${context.byteLength ?? "invalid"}, hasFileName=${context.hasFileName}.`,
    );
  }
  return resourceAccepted(Object.freeze({
    purpose: input.purpose,
    fileName: input.fileName.trim(),
    mediaType,
    bytes: Uint8Array.from(input.bytes),
  }));
}

function freezeCatalog(snapshot: ResourceCatalogSnapshot): ResourceCatalogSnapshot {
  return Object.freeze({
    ...snapshot,
    resources: Object.freeze(snapshot.resources.map((resource) => Object.freeze({
      ...resource,
      ref: Object.freeze({ ...resource.ref }),
      source: Object.freeze({ ...resource.source }),
      logicalPlacement: Object.freeze({ ...resource.logicalPlacement }),
      files: resource.files === null ? null : Object.freeze([...resource.files]),
    }) as NetworkResourceDescriptor)),
  });
}

function builtinPlacementFor(resourceId: string): ResourceLogicalPlacement {
  const tail = resourceId.slice("builtin/".length);
  return Object.freeze({
    provider: "application",
    server: null,
    canonicalPath: tail.startsWith("game/") ? tail : `application/${tail}`,
    identityClass: "application-builtin" as const,
  });
}

function safeSemanticSlot(value: string): boolean {
  return value.length > 0 && value.length <= 512 && /^[A-Za-z0-9._:/-]+$/.test(value) && !value.includes("//");
}

function invalid<T>(capability: string): ResourceResult<T> {
  return resourceRejected(
    "invalid-resource-request",
    capability,
    "The application resource manager rejected an invalid or ambiguous main-program resource operation.",
  );
}

function integrityFailure<T>(capability: string): ResourceResult<T> {
  return resourceRejected(
    "resource-integrity",
    capability,
    "Resource bytes no longer match the integrity observed by the main program.",
  );
}
