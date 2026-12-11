import { createContext, useContext, useEffect } from "react";

export type StartupPart = "session" | "editor-audio" | "editor" | "sound" | "home-image" | "home-page" | "background";
/** `error` is shown to the user as the startup failure, so it must be text written for users (docs/UX_WRITING.md §3). */
export interface StartupReadiness {
  /** `offerNewProject`: the failure lies in the saved session's own data, so the start also offers a new project. */
  report(part: StartupPart, ready: boolean, error?: string | null, offerNewProject?: boolean): void;
}
export const StartupReadinessContext = createContext<StartupReadiness | null>(null);
export const useIsStartingApplication = () => useContext(StartupReadinessContext) !== null;

/** Only the initial mounted application participates; later edits remain ordinary operations. */
export function useStartupReadiness(part: StartupPart, ready: boolean, error?: string | null, offerNewProject = false) {
  const owner = useContext(StartupReadinessContext);
  useEffect(() => { owner?.report(part, ready, error, offerNewProject); }, [owner, part, ready, error, offerNewProject]);
}
