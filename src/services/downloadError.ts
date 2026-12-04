/**
 * What failed in a download: no answer in time, no connection, a request that could not be sent, a transfer
 * that broke off, an HTTP error status, or the local destination. The native side names the same kinds
 * (DownloadError in src-tauri/src/download.rs).
 */
export type DownloadFailureKind = "timeout" | "connection" | "request" | "interrupted" | "http-status" | "local";

/** Diagnostic message is retained for logs; userMessage is safe for UI display. */
export class DownloadFailure extends Error {
  constructor(message: string, readonly userMessage: string, readonly kind: DownloadFailureKind | null = null) {
    super(message);
    this.name = "DownloadFailure";
  }
}

const DOWNLOAD_FAILURE_KINDS: readonly string[] = ["timeout", "connection", "request", "interrupted", "http-status", "local"];
export function downloadFailureKind(value: unknown): DownloadFailureKind | null {
  return typeof value === "string" && DOWNLOAD_FAILURE_KINDS.includes(value) ? value as DownloadFailureKind : null;
}

/** The kinds that mean the network or the server could not be reached, as opposed to a bad answer or broken data. */
export function isUnreachableKind(kind: DownloadFailureKind | null | undefined): boolean {
  return kind === "timeout" || kind === "connection" || kind === "request";
}

/**
 * The download failure an error came from, if any: the error itself, the network kind of the resource failure
 * it carries (`failure.network`), or the same of an error it names as its cause.
 */
export function networkFailureKind(error: unknown): DownloadFailureKind | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth += 1) {
    if (current instanceof DownloadFailure) return current.kind ?? undefined;
    const failure = "failure" in current ? current.failure : current;
    if (failure !== null && typeof failure === "object" && "network" in failure) {
      const kind = downloadFailureKind(failure.network);
      if (kind !== null) return kind;
    }
    current = "cause" in current ? current.cause : null;
  }
  return undefined;
}

/** Whether an error came from a download that could not reach the network or the server. */
export function isNetworkUnreachable(error: unknown): boolean {
  return isUnreachableKind(networkFailureKind(error));
}

/**
 * `error`, naming `cause` as what it came from: a wrapper that rewords a failure keeps what kind of failure it was.
 */
export function withCause<E extends Error>(error: E, cause: unknown): E {
  return Object.assign(error, { cause });
}

/**
 * One error for several failed attempts. It names a cause only when every attempt failed for want of the
 * network: then so did the whole.
 */
export function withCommonCause<E extends Error>(error: E, causes: readonly unknown[]): E {
  return causes.length > 0 && causes.every(isNetworkUnreachable) ? withCause(error, causes[0]) : error;
}

/**
 * Whether a failure text (often a resource boundary that already lost its DownloadFailure) says the network or the
 * server could not be reached, as opposed to a bad response or broken data.
 */
export function isNetworkUnreachableMessage(message: string): boolean {
  return /\[(connection|timeout)\]|error sending request|dns error|failed to lookup address|No server catalog could be loaded|资源请求失败或传输中断|网络连接或读取超时/i
    .test(message);
}

export function userFacingErrorMessage(error: unknown): string {
  return error instanceof DownloadFailure ? error.userMessage
    : error instanceof Error ? error.message : String(error);
}
