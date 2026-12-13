/*
 * Installing an update from the app (tauri-plugin-updater): the release's installer, signed with the project's
 * updater key and checked against the public key in tauri.conf.json before it runs. Betas follow the beta manifest,
 * releases the stable one (the release workflow writes which into the build's configuration).
 */

import { isMobileRuntime } from "./mobileRuntime";

declare const __GARUPA_RELEASE_BUILD__: boolean;

/**
 * Whether this build installs updates itself: a release build on Windows or macOS. Linux packages (deb, rpm) are
 * updated through the system, and Android has no updater: those open the release page instead.
 */
export function canInstallUpdates(): boolean {
  if (!__GARUPA_RELEASE_BUILD__ || isMobileRuntime()) return false;
  return /Windows|Macintosh|Mac OS X/.test(navigator.userAgent);
}

/**
 * Downloads and installs the update the manifest offers, then restarts. False when the manifest offers none for this
 * platform (not published for it yet): the caller opens the release page instead.
 */
export async function installUpdate(onProgress: (downloaded: number, total: number | null) => void,
  onInstalling: () => void): Promise<boolean> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: 30_000 });
  if (!update) return false;
  let downloaded = 0, total: number | null = null;
  await update.downloadAndInstall(event => {
    if (event.event === "Started") total = event.data.contentLength ?? null;
    else if (event.event === "Progress") downloaded += event.data.chunkLength;
    else if (event.event === "Finished") { onInstalling(); return; }
    onProgress(downloaded, total);
  });
  // Windows: the installer has already closed the app. macOS: the new bundle is in place, start it.
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
  return true;
}
