import { resourceFailureAsError } from "../resources/contracts";
import { originalSkinResourceRef } from "../resources/originalSkinResourceRef";
import { useCallback } from "react";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { type ResourceRef } from "../resources/contracts";
import { resolveOriginalPreviewSkin } from "../simulator/public/settings";
import type { SimulatorOriginalSkinSettings } from "../simulator/public/contracts";

/** Resolve first, acquire all enabled packages, then let the caller commit the choice. */
export function useOriginalSpecialSkinPreparation() {
  const manager = useApplicationResourceManager();
  return useCallback(async (settings: SimulatorOriginalSkinSettings) => {
    const recipe = resolveOriginalPreviewSkin(settings);
    const resources = new Set([recipe.note.logicalResource, recipe.field.logicalResource,
      recipe.tapEffect.logicalResource, recipe.tapSE.logicalResource, recipe.judge.logicalResource,
      recipe.background.logicalResource, recipe.directional.noteLogicalResource,
      recipe.directional.effectLogicalResource, recipe.directional.seLogicalResource,
      recipe.background.route === "special" ? `${recipe.background.logicalResource}preview` : null]);
    const refs: Record<string, ResourceRef> = {};
    for (const resource of resources) {
      if (!resource) continue;
      const ref = originalSkinResourceRef(resource);
      if (ref.status === "rejected") throw resourceFailureAsError(ref.failure);
      refs[resource] = ref.value;
    }
    const catalog = await manager.prepareCatalogForRefs("bestdori", Object.values(refs));
    if (catalog.status === "rejected") throw resourceFailureAsError(catalog.failure);
    const snapshot = await manager.createSnapshotFromRefs(refs);
    if (snapshot.status === "rejected") throw resourceFailureAsError(snapshot.failure);
    const lease = await manager.acquireSnapshot(snapshot.value.snapshotId);
    if (lease.status === "rejected") throw resourceFailureAsError(lease.failure);
    return lease.value;
  }, [manager]);
}
