import { useCallback, useEffect, useState } from "react";
import type { ApplicationResourceManager } from "./applicationResourceManager";
import { appLog } from "../logging/applicationLogger";
import { userFacingReason } from "../services/userFacingError";
import { resourceFailureAsError, type ResourceConsumerLease } from "./contracts";
import type { ApplicationResourceSlot, ChartMediaResources } from "./selections";

export type ChartMediaPurpose = "bgm" | "cover" | "mv" | "illustBackground";

const SLOT_BY_PURPOSE: Readonly<Record<ChartMediaPurpose, ApplicationResourceSlot>> = Object.freeze({
  bgm: "chart-media.bgm",
  cover: "chart-media.cover",
  mv: "chart-media.mv",
  illustBackground: "chart-media.illust-background",
});

interface ChartMediaLeaseState {
  readonly leases: Readonly<Partial<Record<ChartMediaPurpose, ResourceConsumerLease>>>;
  readonly paths: Readonly<Partial<Record<ChartMediaPurpose, string>>>;
  readonly urls: Readonly<Partial<Record<ChartMediaPurpose, string>>>;
  readonly mediaTypes: Readonly<Partial<Record<ChartMediaPurpose, string>>>;
  /** The media that could not be opened (their file gone or unreadable), with why (for the log): the others open regardless. */
  readonly unavailable: Readonly<Partial<Record<ChartMediaPurpose, string>>>;
  /** The selection itself was refused: text written for users. */
  readonly error: string | null;
}

const EMPTY_STATE: ChartMediaLeaseState = Object.freeze({
  leases: Object.freeze({}),
  paths: Object.freeze({}),
  urls: Object.freeze({}),
  mediaTypes: Object.freeze({}),
  unavailable: Object.freeze({}),
  error: null,
});

type Opened =
  | { purpose: ChartMediaPurpose; lease: ResourceConsumerLease; path: string; mediaType: string; url: string }
  | { purpose: ChartMediaPurpose; failure: string };

export function useChartMediaLease(
  manager: ApplicationResourceManager,
  media: ChartMediaResources,
) {
  const [state, setState] = useState<ChartMediaLeaseState>(EMPTY_STATE);

  useEffect(() => {
    let disposed = false;
    const owned: ResourceConsumerLease[] = [];
    const releaseAll = () => { for (const lease of owned.splice(0)) void lease.release(); };
    // Each medium is leased on its own: one whose file is gone leaves the others (and the editor) usable.
    const open = async (purpose: ChartMediaPurpose): Promise<Opened> => {
      const slot = SLOT_BY_PURPOSE[purpose];
      let lease: ResourceConsumerLease | null = null;
      try {
        const snapshot = await manager.createSnapshot([slot]);
        if (snapshot.status === "rejected") throw new Error(`${snapshot.failure.capability}: ${snapshot.failure.boundary}`);
        const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
        if (acquired.status === "rejected") throw new Error(`${acquired.failure.capability}: ${acquired.failure.boundary}`);
        lease = acquired.value;
        owned.push(lease);
        const files = lease.listFiles(slot);
        if (files.length !== 1) throw new Error(`chart media slot ${slot} requires exactly one file`);
        const url = await lease.openObjectUrl(slot, files[0]!.logicalPath);
        return { purpose, lease, path: files[0]!.logicalPath, mediaType: files[0]!.mediaType, url };
      } catch (error) {
        if (lease !== null) {
          owned.splice(owned.indexOf(lease), 1);
          void lease.release();
        }
        return { purpose, failure: error instanceof Error ? error.message : String(error) };
      }
    };
    void (async () => {
      const changes: Partial<Record<ApplicationResourceSlot, ChartMediaResources[keyof ChartMediaResources]>> = {
        "chart-media.bgm": media.bgm,
        "chart-media.cover": media.cover,
        "chart-media.mv": media.mv,
        "chart-media.illust-background": media.illustBackground,
      };
      const selected = manager.replaceSelection(changes);
      if (selected.status === "rejected") throw resourceFailureAsError(selected.failure, `${selected.failure.capability}: ${selected.failure.boundary}`);
      const purposes = (Object.keys(SLOT_BY_PURPOSE) as ChartMediaPurpose[])
        .filter((purpose) => media[purpose] !== null);
      if (purposes.length === 0) {
        if (!disposed) setState(EMPTY_STATE);
        return;
      }
      const opened = await Promise.all(purposes.map(open));
      if (disposed) {
        releaseAll();
        return;
      }
      const leases: Partial<Record<ChartMediaPurpose, ResourceConsumerLease>> = {};
      const paths: Partial<Record<ChartMediaPurpose, string>> = {};
      const urls: Partial<Record<ChartMediaPurpose, string>> = {};
      const mediaTypes: Partial<Record<ChartMediaPurpose, string>> = {};
      const unavailable: Partial<Record<ChartMediaPurpose, string>> = {};
      for (const item of opened) {
        if ("failure" in item) { unavailable[item.purpose] = item.failure; continue; }
        leases[item.purpose] = item.lease;
        paths[item.purpose] = item.path;
        urls[item.purpose] = item.url;
        mediaTypes[item.purpose] = item.mediaType;
      }
      setState(Object.freeze({
        leases: Object.freeze(leases),
        paths: Object.freeze(paths),
        urls: Object.freeze(urls),
        mediaTypes: Object.freeze(mediaTypes),
        unavailable: Object.freeze(unavailable),
        error: null,
      }));
    })().catch((error) => {
      releaseAll();
      const reason = userFacingReason(error);
      if (reason === null) appLog("error", "editor.chart-media.selection-failed", { error });
      if (!disposed) setState(Object.freeze({ ...EMPTY_STATE, error: reason ?? "工程媒体文件加载失败，请重新打开工程。" }));
    });
    return () => {
      disposed = true;
      releaseAll();
    };
  }, [manager, media]);

  const readBytes = useCallback(async (purpose: ChartMediaPurpose): Promise<Uint8Array | null> => {
    const path = state.paths[purpose], lease = state.leases[purpose];
    if (lease === undefined || path === undefined) return null;
    return lease.readBytes(SLOT_BY_PURPOSE[purpose], path);
  }, [state]);

  return Object.freeze({
    urls: state.urls,
    mediaTypes: state.mediaTypes,
    unavailable: state.unavailable,
    error: state.error,
    readBytes,
  });
}
