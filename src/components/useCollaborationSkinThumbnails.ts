import { isNetworkUnreachable } from "../services/downloadError";
import { appLog } from "../logging/applicationLogger";
import { userFacingReason } from "../services/userFacingError";
import { resourceFailureAsError } from "../resources/contracts";
import { useEffect, useRef, useState } from "react";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { CURRENT_COLLABO_SKINS } from "../simulator/public/settings";
import { loadCollaborationSkinThumbnail } from "../skin/thumbnails/collaborationSkinThumbnailResource";

export function useCollaborationSkinThumbnails(enabled: boolean, onError?: (message: string, unreachable?: boolean) => void) {
  const manager = useApplicationResourceManager(), report = useRef(onError); report.current = onError;
  const [urls, setUrls] = useState<Readonly<Record<number, string | null>>>({});
  useEffect(() => {
    if (!enabled) return;
    let active = true, finished = false;
    const derived = new Set<string>();
    setUrls({});
    const release = () => {
      derived.forEach(url => URL.revokeObjectURL(url)); derived.clear();
    };
    void (async () => {
      const catalog = await manager.prepareCatalog("bestdori");
      if (catalog.status === "rejected") throw resourceFailureAsError(catalog.failure);
      const rendered = new Map<string, string | null>(), failures: string[] = [], causes: unknown[] = [];
      for (const master of CURRENT_COLLABO_SKINS.filter(row => row.selectable)) {
        if (!active) return;
        const key = `${master.notesBundleName ?? "skin00"}|${master.laneBundleName ?? "skin00"}`;
        if (!rendered.has(key)) {
          try {
            const blob = await loadCollaborationSkinThumbnail(manager, master);
            if (!active) return;
            const url = URL.createObjectURL(blob); derived.add(url); rendered.set(key, url);
          } catch (cause) {
            rendered.set(key, null); failures.push(`${key}: ${String(cause)}`); causes.push(cause);
          }
        }
        if (active) setUrls(previous => ({ ...previous, [master.selectionId]: rendered.get(key)! }));
      }
      // Unreachable only when every thumbnail failed for want of the network.
      if (failures.length) appLog("warn", "settings.collaboration-thumbnails-failed", { failures });
      if (active && failures.length) report.current?.("部分联动皮肤预览图加载失败，已跳过显示。", causes.every(isNetworkUnreachable));
    })().catch(cause => {
      const reason = userFacingReason(cause);
      if (reason === null) appLog("error", "settings.collaboration-thumbnails-failed", { cause });
      if (active) report.current?.(reason ?? "联动皮肤预览图加载失败。", isNetworkUnreachable(cause));
    })
      .finally(() => { finished = true; if (!active) release(); });
    return () => { active = false; if (finished) release(); };
  }, [enabled, manager]);
  return urls;
}
