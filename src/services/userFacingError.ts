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
 * What failed and why, when the error carries a reason written for the user: `{what}：{reason}` for text that stays on
 * one line or goes inside another message ("line"), `{what}：\n{reason}` for text a dialog shows on its own, the reason
 * on a line of its own ("dialog"). Without such a reason, `{what}。` alone. It logs nothing: the caller logs the error.
 */
export function describeFailure(what: string, error: unknown, layout: "line" | "dialog"): string {
  const reason = userFacingReason(error);
  return reason === null ? `${what}。` : `${what}：${layout === "dialog" ? "\n" : ""}${reason}`;
}

/**
 * A wrapper written for the user that keeps `cause`: describeFailure's "line" text, the cause going to the log under
 * `event` when it carries no reason for the user.
 */
export function wrappedFailure(what: string, cause: unknown, event: string): UserFacingError {
  if (userFacingReason(cause) === null) appLog("error", event, { error: cause });
  return new UserFacingError(describeFailure(what, cause, "line"), cause);
}

/**
 * A failure as a dialog shows it: describeFailure's "dialog" text, the error going to the log under `event` when it
 * carries no reason for the user.
 */
export function failureText(what: string, error: unknown, event: string): string {
  if (userFacingReason(error) === null) appLog("error", event, { error });
  return describeFailure(what, error, "dialog");
}
