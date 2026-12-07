import { appLog } from "../logging/applicationLogger";
import { DownloadFailure } from "./downloadError";

/**
 * An error whose message is written for the user (docs/UX_WRITING.md). Any other error is internal: its message
 * goes to the log and never to the screen.
 */
export class UserFacingError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "UserFacingError";
    if (cause !== undefined) Object.assign(this, { cause });
  }
}

/** The part of an error written for the user, if it has one. */
export function userFacingReason(error: unknown): string | null {
  if (error instanceof DownloadFailure) return error.userMessage;
  if (error instanceof UserFacingError) return error.message;
  // A resource failure (ResourceFailureError in src/resources/contracts.ts, which imports this file) carries the
  // user's text, when it has one, as `failure.userMessage`.
  if (error instanceof Error && "failure" in error) {
    const failure = (error as { failure?: { userMessage?: unknown } }).failure;
    if (typeof failure?.userMessage === "string" && failure.userMessage !== "") return failure.userMessage;
  }
  return null;
}

/**
 * A wrapper written for the user that keeps `cause`: `{what}：{reason}` when the cause carries a reason written for
 * the user; otherwise `{what}。` alone, the cause going to the log under `event`.
 */
export function wrappedFailure(what: string, cause: unknown, event: string): UserFacingError {
  const reason = userFacingReason(cause);
  if (reason === null) appLog("error", event, { error: cause });
  return new UserFacingError(reason === null ? `${what}。` : `${what}：${reason}`, cause);
}

/**
 * A failure as shown: `{what}：\n{reason}` when the error carries a reason written for the user; otherwise `{what}。`
 * alone, the error itself going to the log under `event`.
 */
export function failureText(what: string, error: unknown, event: string): string {
  const reason = userFacingReason(error);
  if (reason === null) {
    appLog("error", event, { error });
    return `${what}。`;
  }
  return `${what}：\n${reason}`;
}
