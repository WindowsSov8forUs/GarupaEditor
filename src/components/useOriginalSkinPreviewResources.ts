import { isNetworkUnreachable } from "../services/downloadError";
import { UserFacingError, userFacingReason } from "../services/userFacingError";
import { appLog } from "../logging/applicationLogger";
import { resourceFailureAsError } from "../resources/contracts";
import { lowerBasename } from "../skin/lowerBasename";
import { originalSkinResourceRef } from "../resources/originalSkinResourceRef";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { type ResourceConsumerLease, type ResourceRef } from "../resources/contracts";
import { type ResolvedOriginalSkinRecipe } from "../simulator/public/settings";
import { readOriginalPreviewSprites, type OriginalPreviewSprite } from "./originalPreviewSprites";
import selection from "../data/originalSkinSelection.json";

type Samples = {
  note: Readonly<Record<number, readonly string[]>>;
  directional: Readonly<Record<number, readonly string[]>>;
};
export interface OriginalSkinPreviewResources extends Samples {
  key: string;
  lane: string | null;
  background: string | null;
  judge: OriginalPreviewSprite | null;
}
const EMPTY_SAMPLES: Samples = Object.freeze({ note: Object.freeze({}), directional: Object.freeze({}) });
async function image(lease: ResourceConsumerLease, slot: string, name: string): Promise<string> {
  const files = lease.listFiles(slot).filter(file => lowerBasename(file.logicalPath) === name);
  if (files.length !== 1) throw new Error(`SkinPreview requires one ${slot}/${name}; found ${files.length}.`);
  return lease.openObjectUrl(slot, files[0]!.logicalPath);
}
function ref(logical: string): ResourceRef {
  const value = originalSkinResourceRef(logical);
  if (value.status === "rejected") throw resourceFailureAsError(value.failure);
  return value.value;
}
async function settledImages<T>(tasks: readonly Promise<T>[]): Promise<T[]> {
  // A failed sibling must not release the lease while other reads are in flight.
  const settled = await Promise.allSettled(tasks);
  const failure = settled.find(item => item.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return settled.map(item => (item as PromiseFulfilledResult<T>).value);
}

/** Sample rows and the selected lane own separate leases; lane changes do not erase the sample list. */
export function useOriginalSkinPreviewResources(
  recipe: ResolvedOriginalSkinRecipe,
  onError?: (message: string, unreachable?: boolean) => void,
  options?: { readonly includeSamples?: boolean },
) {
  const includeSamples = options?.includeSamples !== false;
  const manager = useApplicationResourceManager(), error = useRef(onError); error.current = onError;
  const fieldResource = recipe.field.logicalResource!, fieldBundle = recipe.field.bundleName!;
  const backgroundResource = recipe.background.route === "special" ? `${recipe.background.logicalResource}preview` : null;
  const key = `${fieldResource}:${backgroundResource ?? "default"}`;
  const [samples, setSamples] = useState<Samples | null>(null);
  const [field, setField] = useState<{ key: string; lane: string; judge: OriginalPreviewSprite; background: string | null } | null>(null);
  useEffect(() => {
    if (!includeSamples) {
      setSamples(null);
      return;
    }
    let active = true, finished = false, lease: ResourceConsumerLease | null = null;
    const release = () => {
      const owner = lease; lease = null;
      if (owner) void owner.release().catch(cause => console.error("Skin sample cleanup failed", cause));
    };
    setSamples(null);
    void (async () => {
      const refs: Record<string, ResourceRef> = {};
      for (const row of selection.note) refs[`preview.note.${row.setting}`] = ref(`ingameskin/noteskin/${row.bundleName}sample`);
      for (const row of selection.directional) refs[`preview.directional.${row.setting}`] = ref(`ingameskin/noteskin/directionalflick${row.bundleName}sample`);
      const catalog = await manager.prepareCatalogForRefs("bestdori", Object.values(refs));
      if (!active) return;
      let activeRefs: Record<string, ResourceRef> = refs;
      let snapshot = catalog.status === "accepted" ? await manager.createSnapshotFromRefs(refs) : null;
      if (snapshot === null || snapshot.status === "rejected") {
        // Offline or uncached remote samples: still show builtin and cached sample rows.
        const availableEntries = (await Promise.all(
          Object.entries(refs).map(async ([slot, itemRef]) => (await manager.isLocallyAvailable(itemRef) ? [slot, itemRef] as const : null)),
        )).filter((entry): entry is readonly [string, ResourceRef] => entry !== null);
        if (availableEntries.length === 0) {
          throw snapshot?.status === "rejected" ? resourceFailureAsError(snapshot.failure)
            : catalog.status === "rejected" ? resourceFailureAsError(catalog.failure) : new UserFacingError("无法加载皮肤预览图");
        }
        activeRefs = Object.fromEntries(availableEntries);
        snapshot = await manager.createSnapshotFromRefs(activeRefs);
      }
      if (snapshot.status === "rejected") throw resourceFailureAsError(snapshot.failure);
      if (!active) return;
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") throw resourceFailureAsError(acquired.failure);
      lease = acquired.value;
      if (!active) return;
      const owner = lease;
      const requests = [
        ...selection.note.map(row => ({ setting: row.setting, kind: "note" as const, slot: `preview.note.${row.setting}`,
          names: ["note_normal_3.png", "note_skill_3.png", "note_long_3.png", "note_flick_3.png"] })),
        ...selection.directional.map(row => ({ setting: row.setting, kind: "directional" as const,
          slot: `preview.directional.${row.setting}`, names: ["note_flick_l_3.png", "note_flick_r_3.png"] })),
      ].filter(row => row.slot in activeRefs);
      const rows = await settledImages(requests.map(row => settledImages(row.names.map(name => image(owner, row.slot, name)))));
      const next = { note: {} as Record<number, readonly string[]>, directional: {} as Record<number, readonly string[]> };
      requests.forEach((row, index) => { next[row.kind][row.setting] = rows[index]!; });
      if (active) setSamples(next);
    })().catch(cause => {
      const reason = userFacingReason(cause);
      if (reason === null) appLog("error", "skin-preview.resources-failed", { cause });
      if (active) error.current?.(reason ?? "皮肤资源读取失败。", isNetworkUnreachable(cause));
      release();
    }).finally(() => { finished = true; if (!active) release(); });
    return () => { active = false; if (finished) release(); };
  }, [manager, includeSamples]);
  useEffect(() => {
    let active = true, finished = false, lease: ResourceConsumerLease | null = null;
    const derived = new Set<string>();
    const release = () => {
      derived.forEach(url => URL.revokeObjectURL(url)); derived.clear();
      const owner = lease; lease = null;
      if (owner) void owner.release().catch(cause => console.error("Skin lane cleanup failed", cause));
    };
    setField(null);
    void (async () => {
      const fieldRefs: Record<string, ResourceRef> = {
        "preview.field": ref(fieldResource),
        ...(backgroundResource ? { "preview.background": ref(backgroundResource) } : {}),
      };
      const catalog = await manager.prepareCatalogForRefs("bestdori", Object.values(fieldRefs));
      if (catalog.status === "rejected") throw resourceFailureAsError(catalog.failure);
      if (!active) return;
      const snapshot = await manager.createSnapshotFromRefs(fieldRefs);
      if (snapshot.status === "rejected") throw resourceFailureAsError(snapshot.failure);
      if (!active) return;
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") throw resourceFailureAsError(acquired.failure);
      lease = acquired.value;
      if (!active) return;
      const background = backgroundResource ? await image(lease, "preview.background", "previewbg.png") : null;
      const lane = await image(lease, "preview.field", "bg_line_rhythm.png");
      const sprites = await readOriginalPreviewSprites(lease, "preview.field", fieldBundle, async canvas => {
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value =>
          value ? resolve(value) : reject(new Error("Preview sprite encoding failed."))));
        const url = URL.createObjectURL(blob); derived.add(url); return url;
      }, new Set(["game_play_line"]));
      const judge = sprites.get("game_play_line");
      if (!judge) throw new Error("Original preview requires the game_play_line Sprite.");
      if (active) setField({ key, lane, judge, background });
    })().catch(cause => {
      const reason = userFacingReason(cause);
      if (reason === null) appLog("error", "skin-preview.resources-failed", { cause });
      if (active) error.current?.(reason ?? "皮肤资源读取失败。", isNetworkUnreachable(cause));
      release();
    }).finally(() => { finished = true; if (!active) release(); });
    return () => { active = false; if (finished) release(); };
  }, [manager, fieldResource, fieldBundle, backgroundResource, key]);
  return useMemo<OriginalSkinPreviewResources>(() => ({
    key, ...(samples ?? EMPTY_SAMPLES),
    lane: field?.key === key ? field.lane : null,
    background: field?.key === key ? field.background : null,
    judge: field?.key === key ? field.judge : null,
  }), [samples, field, key]);
}

/**
 * One field skin's lane image (bg_line_rhythm), by its logical resource (e.g. "ingameskin/fieldskin/skin00"): an
 * object URL while the lease is held, null while loading or for no resource.
 */
export function useOriginalFieldLane(fieldResource: string | null, onError?: (message: string, unreachable?: boolean) => void): string | null {
  const manager = useApplicationResourceManager(), error = useRef(onError); error.current = onError;
  const [loaded, setLoaded] = useState<{ resource: string; url: string } | null>(null);
  useEffect(() => {
    setLoaded(null);
    if (fieldResource === null) return;
    let active = true, finished = false, lease: ResourceConsumerLease | null = null;
    const release = () => {
      const owner = lease; lease = null;
      if (owner) void owner.release().catch(cause => console.error("Field lane cleanup failed", cause));
    };
    void (async () => {
      const fieldRef = ref(fieldResource);
      const catalog = await manager.prepareCatalogForRefs("bestdori", [fieldRef]);
      if (catalog.status === "rejected") throw resourceFailureAsError(catalog.failure);
      if (!active) return;
      const snapshot = await manager.createSnapshotFromRefs({ "preview.field": fieldRef });
      if (snapshot.status === "rejected") throw resourceFailureAsError(snapshot.failure);
      if (!active) return;
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") throw resourceFailureAsError(acquired.failure);
      lease = acquired.value;
      if (!active) return;
      const url = await image(lease, "preview.field", "bg_line_rhythm.png");
      if (active) setLoaded({ resource: fieldResource, url });
    })().catch(cause => {
      const reason = userFacingReason(cause);
      if (reason === null) appLog("error", "skin-preview.resources-failed", { cause });
      if (active) error.current?.(reason ?? "皮肤资源读取失败。", isNetworkUnreachable(cause));
      release();
    }).finally(() => { finished = true; if (!active) release(); });
    return () => { active = false; if (finished) release(); };
  }, [manager, fieldResource]);
  return loaded?.resource === fieldResource ? loaded.url : null;
}
