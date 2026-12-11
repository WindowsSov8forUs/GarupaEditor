import { loggedInvoke as invoke } from "../../logging/applicationLogger";
import { DownloadFailure, downloadFailureKind, type DownloadFailureKind } from "../downloadError";
import { UserFacingError } from "../userFacingError";

export function isTauriRuntimeEnvironment(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const tauriWindow = window as Window & { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown };
  if ("__TAURI_INTERNALS__" in tauriWindow || "__TAURI__" in tauriWindow) {
    return true;
  }
  if (typeof window.location?.protocol === "string" && window.location.protocol === "tauri:") {
    return true;
  }
  if (typeof navigator !== "undefined" && /\btauri\b/i.test(navigator.userAgent ?? "")) {
    return true;
  }
  return false;
}

/** Network commands that can report their transfer as background (progress only, never the download screen). */
const BACKGROUND_CAPABLE = new Set(["bestdori_fetch_json", "bestdori_fetch_json_conditional", "bestdori_fetch_binary",
  "bestdori_fetch_to_resource_stage", "official_music_request"]);
let backgroundDepth = 0;
/**
 * Runs work whose transfers are background revalidation: while it runs, the network commands above are sent as
 * background transfers. A user-initiated download that overlaps the window is reported the same way.
 */
export async function inBackgroundNetwork<T>(action: () => Promise<T>): Promise<T> {
  backgroundDepth += 1;
  try { return await action(); }
  finally { backgroundDepth -= 1; }
}

/** Commands that reject with their message and, for a failed request, what failed in it. */
const PLAIN_TEXT_FAILURES = new Set(["bestdori_post_json", "bestdori_post_multipart_file"]);
/**
 * The failure of such a command. These commands used to reject with their message as plain text: printed, this is
 * still that text. The text is the native diagnostic (it can hold the server's answer), so it is not written for the
 * user; what failed in the request is kept for networkFailureKind (`failure.network`).
 */
class PlainCommandFailure extends Error {
  readonly failure: { readonly network: DownloadFailureKind | null };
  constructor(message: string, kind: DownloadFailureKind | null) { super(message); this.failure = { network: kind }; }
  override toString(): string { return this.message; }
}
/** Commands whose rejection may carry a message written for the user (`userMessage`) besides the diagnostic. */
const USER_MESSAGE_FAILURES = new Set(["notgarupa_upload_level"]);

export async function invokeTauriCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const effective = backgroundDepth > 0 && BACKGROUND_CAPABLE.has(command) ? { ...args, background: true } : args;
  try {
    return await invoke<T>(command, effective);
  } catch (error) {
    if ((command === "bestdori_fetch_json" || command === "bestdori_fetch_json_conditional"
      || command === "bestdori_fetch_binary" || command === "bestdori_fetch_binary_background"
      || command === "bestdori_fetch_to_resource_stage" || command === "official_music_request"
      || PLAIN_TEXT_FAILURES.has(command) || USER_MESSAGE_FAILURES.has(command))
      && error !== null && typeof error === "object" && "message" in error && typeof error.message === "string") {
      if (PLAIN_TEXT_FAILURES.has(command)) {
        throw new PlainCommandFailure(error.message, downloadFailureKind("kind" in error ? error.kind : null));
      }
      if ("userMessage" in error && typeof error.userMessage === "string") {
        if (USER_MESSAGE_FAILURES.has(command)) throw new UserFacingError(error.userMessage, new Error(error.message));
        throw new DownloadFailure(error.message, error.userMessage, downloadFailureKind("kind" in error ? error.kind : null));
      }
      // No reason for the user, but what failed in the request is kept (networkFailureKind).
      if (USER_MESSAGE_FAILURES.has(command)) {
        throw new PlainCommandFailure(error.message, downloadFailureKind("kind" in error ? error.kind : null));
      }
      throw new Error(error.message);
    }
    throw error;
  }
}

