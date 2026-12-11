import { encodeBase64 } from "../base64";
import { originalLoading } from "../components/originalLoadingState";
import { sentBytes } from "../nativeByteChannel";
import { loggedInvoke as invoke } from "../logging/applicationLogger";
import { UserFacingError } from "../services/userFacingError";

export type RuntimePlatform = "desktop" | "android" | "ios";

const MOBILE_ROUTE_PAYLOAD_PREFIX = "garupa-editor:mobile-route-payload:";

export type ShareFileParams = {
  fileName: string;
  mimeType: string;
  /** The file's bytes as base64 text, or the token of a file uploaded through the byte channel. */
  base64Data?: string;
  uploadToken?: string;
};

export type PreparedShareFile = {
  path: string;
  fileName: string;
  mimeType: string;
};

export function getRuntimePlatform(): RuntimePlatform {
  if (typeof navigator === "undefined") {
    return "desktop";
  }
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) {
    return "android";
  }
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return "ios";
  }
  return "desktop";
}

export function isMobileRuntime(): boolean {
  return getRuntimePlatform() !== "desktop";
}

export function isDesktopRuntime(): boolean {
  return getRuntimePlatform() === "desktop";
}

function buildMobileRoutePayloadKey(requestId: string): string {
  return `${MOBILE_ROUTE_PAYLOAD_PREFIX}${requestId}`;
}

export function writeMobileRoutePayload<T>(requestId: string, payload: T): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    window.sessionStorage.setItem(
      buildMobileRoutePayloadKey(requestId),
      JSON.stringify(payload),
    );
    return true;
  } catch {
    return false;
  }
}

export function readMobileRoutePayload<T>(requestId: string): T | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(buildMobileRoutePayloadKey(requestId));
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function removeMobileRoutePayload(requestId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.removeItem(buildMobileRoutePayloadKey(requestId));
  } catch {
    // ignore storage cleanup failures
  }
}

export async function shareFile(params: ShareFileParams): Promise<PreparedShareFile> {
  return invoke<PreparedShareFile>("share_file", { params });
}

/** The editor stays mounted under the mobile Simulator and static preview overlays: drop the route
 * without a reload so the page the overlay was opened from is still there. */
export function leaveMobileOverlayRoute(): void {
  if (typeof window === "undefined") return;
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/**
 * The Android back key (MainActivity calls window.__garupaAndroidBack): a live takes it as its hardware back; an open
 * dialog or drawer closes as Esc closes it; in the editor it first takes Esc's steps there; otherwise the topmost page's
 * 返回 is pressed. False (nothing to go back from: the title) lets the activity finish.
 */
export function installAndroidBackHandler(): void {
  if (getRuntimePlatform() !== "android") return;
  (window as unknown as { __garupaAndroidBack?: () => boolean }).__garupaAndroidBack = () => {
    if (window.location.hash.startsWith("#simulator")) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "BrowserBack" }));
      return true;
    }
    // A dialog or a side drawer (the filter and editor options) closes on Esc before the page goes back.
    if (document.querySelector(".modal-transition-mask, .music-filter-drawer")) {
      // From the focused element, as a pressed key is: the title only lets through keys from within itself.
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      return true;
    }
    // In the editor the key first does what Esc does there (drops a Slide start, puts the tool down, drops the
    // selection, one at a time): a touch screen has no other way to; the page goes back once nothing is left.
    // Not under the static preview: the editor stays mounted (and visible to checkVisibility) beneath its overlay.
    const board = document.querySelector(".mobile-route-overlay") ? null : document.querySelector<HTMLElement>(".playfield-board");
    if (board && !board.closest("[inert]") && board.checkVisibility()) {
      const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(escape);
      if (escape.defaultPrevented) return true;
    }
    const backs = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="返回"]')]
      .filter(button => !button.disabled && !button.closest("[inert]") && button.checkVisibility());
    const back = backs[backs.length - 1];
    if (!back) return false;
    back.click();
    return true;
  };
}

/**
 * Saves a file where the user picks on Android (the system "save as": MainActivity's GarupaFiles bridge, the storage
 * access framework), as the desktop's save dialogs do. The bytes go through share_file into the app's cache first;
 * the activity copies them to the chosen document. Resolves with the saved name, or null when the user cancels.
 */
export async function saveFileToDevice(fileName: string, mimeType: string, bytes: Uint8Array): Promise<string | null> {
  const bridge = (window as unknown as { GarupaFiles?: { save(id: string, path: string, name: string, mime: string): void } })
    .GarupaFiles;
  if (!bridge || typeof bridge.save !== "function") throw new UserFacingError("移动端仅支持在安卓应用中保存文件。");
  // Writing a large project file to the share cache takes a moment too.
  const indicator = originalLoading.hold("transmitting", {}, { blockInput: true });
  try {
    const sent = await sentBytes(bytes, encodeBase64);
    const prepared = await shareFile({ fileName, mimeType, ...("uploadToken" in sent ? { uploadToken: sent.uploadToken } : { base64Data: sent.base64 }) });
    return await saveStagedFileToDevice(prepared.path, fileName, mimeType);
  } finally {
    indicator.release();
  }
}

/** saveFileToDevice for a file the application has already written to its share cache at `path`. */
export function saveStagedFileToDevice(path: string, fileName: string, mimeType: string): Promise<string | null> {
  const bridge = (window as unknown as { GarupaFiles?: { save(id: string, path: string, name: string, mime: string): void } })
    .GarupaFiles;
  if (!bridge || typeof bridge.save !== "function") throw new UserFacingError("移动端仅支持在安卓应用中保存文件。");
  const id = crypto.randomUUID();
  // The transmitting indicator (input blocked) until the activity reports: the system "save as" covers it while it is
  // open; after it, the copy into the chosen document (a recording or a project with its MV: hundreds of MB) runs.
  const indicator = originalLoading.hold("transmitting", {}, { blockInput: true });
  return new Promise<string | null>((resolve, reject) => {
    pendingSaves.set(id, { resolve, reject });
    try { bridge.save(id, path, fileName, mimeType); }
    catch (error) { pendingSaves.delete(id); reject(error); }
  }).finally(() => indicator.release());
}
type SaveResult = { saved: true; name: string } | { saved: false; error?: string };
const pendingSaves = new Map<string, { resolve(name: string | null): void; reject(error: Error): void }>();
if (typeof window !== "undefined") {
  (window as unknown as { __garupaFileSaved?: (id: string, result: SaveResult) => void }).__garupaFileSaved = (id, result) => {
    const pending = pendingSaves.get(id);
    if (!pending) return;
    pendingSaves.delete(id);
    if (result.saved) pending.resolve(result.name);
    else if (result.error) pending.reject(new Error(result.error));
    else pending.resolve(null);
  };
}
