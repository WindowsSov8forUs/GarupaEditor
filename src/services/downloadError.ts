/** Diagnostic message is retained for logs; userMessage is safe for UI display. */
export class DownloadFailure extends Error {
  constructor(message: string, readonly userMessage: string) {
    super(message);
    this.name = "DownloadFailure";
  }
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
