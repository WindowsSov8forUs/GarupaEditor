import { invoke, isTauri } from "@tauri-apps/api/core";
import { appLog } from "../logging/applicationLogger";
import { connectNativeDownloads, downloadActivity } from "../services/downloadActivity";
import { UserFacingError } from "../services/userFacingError";
import { canInstallUpdates, installUpdate } from "./appUpdate";
import { APP_VERSION } from "./appVersion";
import { checkForUpdate, compareVersions, PROJECT_REPOSITORY_URL, type ReleaseInfo } from "./updateCheck";

type Available = { version: string; notes: string; backendMatches: boolean; downloadBytes: number };
type Status = { enabled: boolean; dropped: string | null };
type DownloadableUpdate =
  | { kind: "frontend"; version: string; notes: string; downloadBytes: number }
  | (ReleaseInfo & { kind: "install" });
export type UpdateOffer = DownloadableUpdate | (ReleaseInfo & { kind: "external" });

async function confirmFrontend(): Promise<boolean> {
  if (!isTauri()) return false;
  const status = await invoke<Status>("frontend_update_status");
  if (status.dropped) appLog("warn", "frontend-update.dropped", { reason: status.dropped });
  if (status.enabled) await invoke("frontend_update_confirm");
  return status.enabled;
}

let confirmation: Promise<boolean> | undefined;
// Rust keeps only the last checked manifest for download. A manual refresh must run after an
// outstanding check, even if its window has already closed and its result will be ignored.
let nativeCheckDone = Promise.resolve();
function checkManifest(signal: AbortSignal) {
  const check = nativeCheckDone.then(() => signal.aborted ? null : invoke<Available | null>("frontend_update_check"));
  nativeCheckDone = check.then(() => {}, () => {});
  return check;
}

async function checkOffer(signal: AbortSignal): Promise<UpdateOffer | null> {
  let enabled: boolean | undefined;
  try {
    enabled = await (confirmation ??= confirmFrontend());
    if (enabled && !signal.aborted) {
      const available = await checkManifest(signal);
      if (available) {
        const { version, notes, backendMatches, downloadBytes } = available;
        if (compareVersions(version, APP_VERSION) <= 0) return null;
        if (backendMatches) return { kind: "frontend", version, notes, downloadBytes };
        return { kind: canInstallUpdates() ? "install" : "external", version, notes,
          url: `${PROJECT_REPOSITORY_URL}/releases/tag/v${version}`, publishedAt: "" };
      }
    }
  } catch (error) {
    if (enabled === undefined) confirmation = undefined;
    appLog("warn", "frontend-update.check-failed", { error });
  }
  if (signal.aborted) return null;
  // A missing or rejected manifest says nothing about the latest full release.
  const release = await checkForUpdate(APP_VERSION, signal);
  return release && { ...release, kind: enabled !== false && canInstallUpdates() ? "install" : "external" };
}

let launchCheck: AbortController | undefined;
let titleOffer: UpdateOffer | null = null;

/** Confirm once at the title, even if the user enters before the check finishes. */
export function checkAtTitle() {
  if (launchCheck) return;
  launchCheck = new AbortController();
  const { signal } = launchCheck;
  void checkOffer(signal).then(offer => {
    if (!signal.aborted) titleOffer = offer;
  }).catch(error => {
    if (!signal.aborted) appLog("warn", "update.check-failed", { error });
  });
}

/** Only the first TAP TO START can show the background result. Never wait for it. */
export function takeTitleOffer(): UpdateOffer | null {
  launchCheck?.abort();
  const offer = titleOffer;
  titleOffer = null;
  return offer;
}

export function checkFromMenu(signal: AbortSignal) {
  takeTitleOffer();
  return checkOffer(signal);
}

export async function downloadUpdate(offer: DownloadableUpdate, onInstalling: () => void) {
  const release = downloadActivity.holdScreen();
  if (offer.kind === "frontend") {
    try {
      appLog("info", "frontend-update.downloading", { version: offer.version, bytes: offer.downloadBytes });
      await connectNativeDownloads();
      await invoke("frontend_update_download");
      // Keep the screen up until the new page takes over.
      window.location.reload();
    } catch (cause) {
      release();
      if (cause && typeof cause === "object" && "userMessage" in cause && typeof cause.userMessage === "string") {
        throw new UserFacingError(cause.userMessage, cause);
      }
      throw cause;
    }
    return;
  }

  const transfer = downloadActivity.begin();
  const finish = () => { transfer.finish(); release(); };
  try {
    const installed = await installUpdate(transfer.progress, () => { finish(); onInstalling(); });
    if (!installed) throw new UserFacingError("这个版本暂时不能在应用内更新，请前往下载");
  } finally {
    finish();
  }
}
