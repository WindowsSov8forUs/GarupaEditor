import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import type { ResourceCatalogProvider } from "../resources/backend";
import { resourceAccepted, type ResourceResult } from "../resources/contracts";
import type { OfficialMasterSnapshot } from "./officialMusicMaster";
import type { OfficialServer, OfficialSourceMedia } from "./officialMusicSources";
import type { LibraryMetadata } from "./officialMusicLibrary";
import type { fetchBestdoriSongIndex, revalidateBestdoriBandsAll1 } from "./bestdori/api";

/** Only successful inputs survive a retry. A cached fallback never counts as a successful check. */
export interface OfficialMusicSession {
  current: ResourceCatalogProvider;
  masters: Partial<Record<OfficialServer, OfficialMasterSnapshot>>;
  index?: Awaited<ReturnType<typeof fetchBestdoriSongIndex>>;
  bands?: Awaited<ReturnType<typeof revalidateBestdoriBandsAll1>>;
  media?: OfficialSourceMedia;
  installed?: { metadata: LibraryMetadata; failure: string; failedServers: readonly OfficialServer[] };
}

// The manager retains its provider across page mounts and reloads of the library module.
// The registration and its install result must live as long as that same manager.
const sessions = new WeakMap<ApplicationResourceManager, OfficialMusicSession>();

export function officialMusicSession(manager: ApplicationResourceManager, provider: ResourceCatalogProvider): ResourceResult<OfficialMusicSession> {
  const existing = sessions.get(manager);
  if (existing) {
    existing.current = provider;
    return resourceAccepted(existing);
  }
  const session: OfficialMusicSession = { current: provider, masters: {} };
  const result = manager.registerCatalogProvider({
    provider: provider.provider,
    refresh: previous => session.current.refresh(previous),
    validatePackageFiles: (descriptor, paths) => session.current.validatePackageFiles!(descriptor, paths),
    install: descriptor => session.current.install(descriptor),
  });
  if (result.status === "rejected") return result;
  sessions.set(manager, session);
  return resourceAccepted(session);
}
