/*
 * Front-end updates at the title (热更新, src-tauri/src/frontend_update.rs). Once a launch, the title asks for the
 * newest published version of its channel: when only the front end changed, its files are downloaded behind the
 * download screen and the page reloads into it; when the back end changed too, the update window opens (the
 * application has to be updated, and restarts). Offline or failing, the title carries on as it is.
 */

import { appLog } from "../logging/applicationLogger";
import { downloadActivity, connectNativeDownloads } from "../services/downloadActivity";
import { APP_VERSION } from "./appVersion";
import { compareVersions } from "./updateCheck";

type Available = { version: string; notes: string; backendMatches: boolean; downloadBytes: number };
type Status = { enabled: boolean; dropped: string | null };

let started = false;

/**
 * Runs once a page load, at the title: the front end it shows is confirmed (one that never got here is dropped at the
 * next launch), then an update is looked for. `needsApplication`: a newer version needs the application updated.
 * `stillAtTitle`: false once the title has been left (the update waits for the next launch then).
 */
export async function updateFrontendAtTitle(needsApplication: () => void, stillAtTitle: () => boolean): Promise<void> {
  if (started) return;
  started = true;
  const { isTauri, invoke } = await import("@tauri-apps/api/core");
  if (!isTauri()) return;
  try {
    const status = await invoke<Status>("frontend_update_status");
    if (status.dropped) appLog("warn", "frontend-update.dropped", { reason: status.dropped });
    if (!status.enabled) return;
    await invoke("frontend_update_confirm");
    const available = await invoke<Available | null>("frontend_update_check");
    if (!available || compareVersions(available.version, APP_VERSION) <= 0 || !stillAtTitle()) return;
    if (!available.backendMatches) { needsApplication(); return; }
    appLog("info", "frontend-update.downloading", { version: available.version, bytes: available.downloadBytes });
    await connectNativeDownloads();
    const release = downloadActivity.holdScreen();
    try {
      await invoke("frontend_update_download");
    } catch (cause) {
      release();
      throw cause;
    }
    // The download screen stays until the page is replaced.
    window.location.reload();
  } catch (cause) {
    // The next launch tries again; the title is not held up for it.
    appLog("warn", "frontend-update.failed", { error: cause });
  }
}
