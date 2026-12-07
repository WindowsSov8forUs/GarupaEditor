import { isNetworkUnreachable } from "../services/downloadError";
import { userFacingReason } from "../services/userFacingError";
import { appLog } from "../logging/applicationLogger";
import { resourceFailureAsError } from "../resources/contracts";
import { originalSkinResourceRef } from "../resources/originalSkinResourceRef";
import { useEffect, useRef, useState } from "react";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { type ResourceRef } from "../resources/contracts";
import { simulatorBuiltinResourceRef } from "../resources/builtin/simulatorBuiltinResourceCatalog";
import { ApplicationSimulatorResourceCapability } from "../app/simulator/ApplicationSimulatorResourceCapability";
import type { SimulatorOriginalSkinSettings } from "../simulator/public/contracts";
import { originalPreviewParticleSelection, prepareOriginalPreviewParticlePack,
  type OriginalPreviewParticleLease, type OriginalPreviewParticlePack } from "../simulator/public/previewParticles";

export function useOriginalPreviewParticleResources(settings: SimulatorOriginalSkinSettings,
  onError?: (message: string, unreachable?: boolean) => void): OriginalPreviewParticlePack | null {
  const manager = useApplicationResourceManager(), report = useRef(onError); report.current = onError;
  const selection = originalPreviewParticleSelection(settings), latest = useRef(selection); latest.current = selection;
  const [result, setResult] = useState<{ key: string; pack: OriginalPreviewParticlePack } | null>(null);
  useEffect(() => {
    const { key, recipe, requirements } = latest.current;
    let active = true, finished = false, lease: OriginalPreviewParticleLease | null = null;
    const release = () => {
      const current = lease; lease = null;
      if (current) void current.release().catch(error => console.error("Preview particle cleanup failed", error));
    };
    setResult(null);
    void (async () => {
      const refs: Record<string, ResourceRef> = {};
      for (const item of requirements) {
        const ref = item.logicalResource.startsWith("portable/")
          ? simulatorBuiltinResourceRef(item.logicalResource)
          : originalSkinResourceRef(item.logicalResource);
        if (ref.status !== "accepted") throw resourceFailureAsError(ref.failure);
        refs[item.logicalResource] = ref.value;
      }
      const catalog = await manager.prepareCatalogForRefs("bestdori", Object.values(refs));
      if (catalog.status !== "accepted") throw resourceFailureAsError(catalog.failure);
      if (!active) return;
      const acquired = await new ApplicationSimulatorResourceCapability(manager, refs).acquire(requirements);
      if (acquired.status !== "accepted") throw resourceFailureAsError(acquired.failure);
      lease = acquired.value;
      if (!active) return;
      const pack = await prepareOriginalPreviewParticlePack(lease, recipe);
      if (active) setResult({ key, pack });
    })().catch(error => {
      const reason = userFacingReason(error);
      if (reason === null) appLog("error", "skin-preview.particles-failed", { error });
      if (active) report.current?.(reason ?? "皮肤资源读取失败。", isNetworkUnreachable(error));
      release();
    }).finally(() => { finished = true; if (!active) release(); });
    return () => { active = false; if (finished) release(); };
  }, [manager, selection.key]);
  return result?.key === selection.key ? result.pack : null;
}
