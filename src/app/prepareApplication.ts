import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import { appLog, startOperation } from "../logging/applicationLogger";
import { bootstrapApplicationResources } from "../resources/applicationResources";
import { loadBuiltinDocumentFonts } from "../resources/builtinDocumentFonts";
import { simulatorBuiltinResourceRef } from "../resources/builtin/simulatorBuiltinResourceCatalog";
import { restoreCachedOfficialMusic } from "../services/officialMusicLibrary";
import { listApplicationBuiltinImages } from "../resources/builtin/builtinResourceCatalog";
import { preloadApplicationRoutes } from "../App";

const STARTUP_DEFAULT_SKIN_RESOURCES = [
  "ingameskin/noteskin/skin00",
  "ingameskin/noteskin/skin00sample",
  "ingameskin/noteskin/directionalflickskin00",
  "ingameskin/noteskin/directionalflickskin00sample",
  "ingameskin/fieldskin/skin00",
  "ingameskin/judgeskin/skin00",
  "ingameskin/bgskin/skin00",
  "sound/tapseskin/skin00",
  "sound/tapseskin/directionalflickskin00",
  "sound/common",
] as const;

/** Startup owns local-only preparation; remote catalogs, extra skins and official masters load on demand. */
export async function prepareApplication(progress: (ratio: number) => void, onManager?: (manager: ApplicationResourceManager) => void) {
  const finish = startOperation("application.startup.prepare");
  try {
    const result = await prepare(progress, onManager);
    finish(undefined, { warningCount: result.warnings.length });
    return result;
  } catch (error) { finish(error); throw error; }
}

async function prepare(progress: (ratio: number) => void, onManager?: (manager: ApplicationResourceManager) => void) {
  const result = await bootstrapApplicationResources(async manager => { onManager?.(manager); });
  if (result.status === "rejected") throw new Error(`${result.failure.capability}: ${result.failure.boundary}`);
  const manager = result.value;
  onManager?.(manager);
  const fractions = [0, 0, 0];
  const weights = [0.2, 0.35, 0.3];
  const report = (stage: number, fraction: number) => {
    fractions[stage] = Math.max(fractions[stage]!, Math.min(1, Math.max(0, fraction)));
    progress(0.05 + fractions.reduce((sum, value, index) => sum + value * weights[index]!, 0));
  };
  progress(0.05);
  const stage = async <T,>(name: string, action: () => Promise<T>): Promise<T> => {
    const finish = startOperation(`application.startup.${name}`);
    try { const value = await action(); finish(); return value; }
    catch (error) { finish(error); throw error; }
  };
  // Startup must succeed completely offline: restore local caches and verify
  // builtin default skin assets without issuing any network requests.
  const results = await Promise.allSettled([
    stage("official-library", () => restoreCachedOfficialMusic(manager, ratio => report(0, ratio))),
    stage("skins", async () => {
      await manager.loadCachedCatalog("bestdori");
      let completed = 0;
      const total = STARTUP_DEFAULT_SKIN_RESOURCES.length;
      for (const logical of STARTUP_DEFAULT_SKIN_RESOURCES) {
        const ref = simulatorBuiltinResourceRef(logical);
        if (ref.status === "rejected") throw new Error(`${ref.failure.capability}: ${ref.failure.boundary}`);
        const ensured = await manager.ensureAvailable(ref.value);
        if (ensured.status === "rejected") throw new Error(`${ensured.failure.capability}: ${ensured.failure.boundary}`);
        report(1, ++completed / total);
      }
    }),
    stage("presentation", async () => {
      const images = listApplicationBuiltinImages();
      let cursor = 0, completed = 0;
      const work = [preloadApplicationRoutes(),
        loadBuiltinDocumentFonts(),
        ...Array.from({ length: 4 }, async () => {
          while (cursor < images.length) {
            const entry = images[cursor++]!;
            const image = new Image(); image.src = entry.url;
            await image.decode();
            report(2, ++completed / images.length);
          }
        })];
      const settled = await Promise.allSettled(work);
      const failure = settled.find(item => item.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      await document.fonts.ready;
      report(2, 1);
    }),
  ] as const);
  const unwrap = <T,>(result: PromiseSettledResult<T>): T => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  };
  const library = unwrap(results[0]);
  unwrap(results[1]);
  unwrap(results[2]);
  progress(0.9);
  if (library.mediaFailures.length) appLog("info", "official.media-not-listed", { slots: library.mediaFailures });
  return { manager, warnings: [] as string[] };
}
