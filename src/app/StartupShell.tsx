import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { originalLoading } from "../components/originalLoadingState";
import { ApplicationResourceProvider } from "../resources/applicationResourceContext";
import { connectNativeDownloads, downloadActivity } from "../services/downloadActivity";
import { DownloadOverlay } from "./DownloadOverlay";
import { TitleScreen } from "./TitleScreen";
import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import type { StartupPart, StartupReadiness } from "./startupReadiness";
import { appLog } from "../logging/applicationLogger";
import PreparedApplication from "./PreparedApplication";
import { TitleNavigationContext } from "./titleNavigation";
import { UserFacingError, userFacingReason } from "../services/userFacingError";

const LoadingIndicators = lazy(() => import("../components/OriginalLoadingIndicators").then(module => ({ default: module.OriginalLoadingIndicators })));
const StartupResourceDialog = lazy(() => import("./StartupResourceDialog"));
const parts: readonly StartupPart[] = ["session", "editor-audio", "editor", "sound", "home-image", "home-page", "background"];
class StartupBoundary extends Component<{ children: ReactNode; failed: (error: unknown) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { this.props.failed(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function StartupShell() {
  const [phase, setPhase] = useState<"title" | "loading" | "ready">("title");
  const entering = useRef(false);
  const [indicatorManager, setIndicatorManager] = useState<ApplicationResourceManager | null>(null);
  const [manager, setManager] = useState<ApplicationResourceManager | null>(null);
  const [error, setError] = useState("");
  /** The failure lies in a saved session that cannot be read: the start offers a new project besides 重试. */
  const [offersNewProject, setOffersNewProject] = useState(false);
  /**
   * Attempts in this launch whose session restore failed for a reason not known to be its data. The first offers only
   * 重试; from the second on a failure that persists must not keep the user out, so it offers a new project as well.
   */
  const sessionFailures = useRef({ count: 0, generation: -1 });
  const [attempt, setAttempt] = useState(0);

  const generation = useRef(0);
  const running = useRef(false);
  const prepared = useRef(false);
  const readyParts = useRef(new Set<StartupPart>());
  useEffect(() => {
    if (phase === "ready") return;
    // The retained editor must not consume global shortcuts behind the title. Keys for the title's own windows (its
    // menu, the account window) reach them and the page's handlers, and stop at the document before the editor's.
    const fromTitle = (event: KeyboardEvent) => event.target instanceof Element && event.target.closest("[data-title-screen]") !== null;
    const blockEditorKeys = (event: KeyboardEvent) => { if (!fromTitle(event)) event.stopImmediatePropagation(); };
    const stopTitleKeys = (event: KeyboardEvent) => { if (fromTitle(event)) event.stopPropagation(); };
    window.addEventListener("keydown", blockEditorKeys, true);
    window.addEventListener("keyup", blockEditorKeys, true);
    document.addEventListener("keydown", stopTitleKeys);
    document.addEventListener("keyup", stopTitleKeys);
    return () => {
      window.removeEventListener("keydown", blockEditorKeys, true);
      window.removeEventListener("keyup", blockEditorKeys, true);
      document.removeEventListener("keydown", stopTitleKeys);
      document.removeEventListener("keyup", stopTitleKeys);
    };
  }, [phase]);
  useEffect(() => {
    if (phase !== "loading" || error) return;
    const timer = window.setInterval(() => {
      appLog("info", "application.startup.waiting", { prepared: prepared.current,
        pending: parts.filter(part => !readyParts.current.has(part)) });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [phase, error]);
  const releaseDownload = useRef<(() => void) | undefined>(undefined);
  const endDownload = useCallback(() => { releaseDownload.current?.(); releaseDownload.current = undefined; }, []);
  useEffect(() => endDownload, [endDownload]);
  const finish = useCallback(() => {
    if (!entering.current || !prepared.current || !parts.every(part => readyParts.current.has(part))) return;
    const current = generation.current;
    // Allow committed images and the home transition to paint underneath.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (entering.current && current === generation.current && prepared.current && parts.every(part => readyParts.current.has(part))) {
        endDownload();
        entering.current = false; running.current = false; sessionFailures.current.count = 0; setPhase("ready");
      }
    }));
  }, [endDownload]);
  const failed = useCallback((value: unknown) => {
    running.current = false; prepared.current = false;
    endDownload();
    setManager(null);
    setError(userFacingReason(value) ?? "本地资源加载失败，请重试。");
    appLog("error", "application.startup.failed", { error: value });
  }, [endDownload]);
  const readiness = useMemo<StartupReadiness>(() => {
    const current = generation.current;
    return { report(part, ready, failure, offerNewProject) {
    if (current !== generation.current) return;
    // A readiness failure is text written for the user (StartupReadiness); its source logs the error.
    if (failure) {
      let newProject = offerNewProject === true, message = failure;
      if (!newProject && part === "session") {
        const failures = sessionFailures.current;
        if (failures.generation !== current) { failures.generation = current; failures.count += 1; }
        if (failures.count >= 2) { newProject = true; message = `${failure}\n仍然失败时可以创建新的工程（原工程将自动备份）。`; }
      }
      setOffersNewProject(newProject); failed(new UserFacingError(message)); return;
    }
    const changed = readyParts.current.has(part) !== ready;
    if (ready) readyParts.current.add(part); else readyParts.current.delete(part);
    if (changed) appLog("info", "application.startup.part", { part, ready,
      pending: parts.filter(value => !readyParts.current.has(value)) });
    finish();
  } }; }, [failed, finish, attempt]);
  const prepare = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    endDownload(); releaseDownload.current = downloadActivity.prepare();
    const current = ++generation.current;
    setError(""); setOffersNewProject(false); setManager(null);
    readyParts.current.clear(); prepared.current = false;
    setAttempt(value => value + 1);
    try {
      await connectNativeDownloads();
      const { prepareApplication } = await import("./prepareApplication");
      const result = await prepareApplication(ratio => { if (current === generation.current) downloadActivity.reportStage(ratio); },
        value => { if (current === generation.current) setIndicatorManager(value); });
      if (current !== generation.current) return;
      running.current = false; prepared.current = true;
      if (result.warnings.length) appLog("warn", "application.startup.warnings", { warnings: result.warnings });
      setManager(result.manager);
    } catch (cause) { if (current === generation.current) failed(cause); }
  }, [failed, endDownload]);
  const retry = useCallback(() => { if (!running.current) void prepare(); }, [prepare]);
  const startingNewProject = useRef(false);
  // 确定 on a session that cannot be restored: the auto-saved chart moves into a backup, and the start runs again
  // with nothing to restore, that is, with a new project.
  const startNewProject = useCallback(async () => {
    if (running.current || startingNewProject.current) return;
    startingNewProject.current = true;
    try {
      await invoke("backup_editor_chart_cache");
    } catch (cause) {
      appLog("error", "session.cache-backup-failed", { error: cause });
      setError("原工程备份失败，未能创建新的工程。");
      return;
    } finally {
      startingNewProject.current = false;
    }
    sessionFailures.current.count = 0;
    void prepare();
  }, [prepare]);
  const enter = useCallback(() => {
    if (entering.current) return;
    entering.current = true;
    setPhase("loading");
    // Retain the prepared application and the unsaved chart on a title round trip.
    if (prepared.current) return;
    void prepare();
  }, [prepare]);
  const returnToTitle = useCallback(() => {
    entering.current = false;
    endDownload();
    setPhase(current => current === "ready" ? "title" : current);
  }, [endDownload]);
  // Startup only restores the cached official library; it revalidates in the background once the application is
  // entered (offline this only logs), so new songs, limited skins and the client version stay current. With no
  // cached library (a fresh install) only the jp master is fetched, for full-length marks on community imports.
  useEffect(() => {
    if (phase !== "ready" || !manager) return;
    void import("../services/officialMusicLibrary").then(module =>
      module.refreshCachedOfficialMusicInBackground() || module.prefetchStandaloneOfficialMaster());
  }, [phase, manager]);
  // Blobs no record, workspace record or snapshot refers to any more (revisions replaced since, removed resources)
  // are removed once a run, a while after startup so the home page is not held behind the resource lock.
  const collected = useRef(false);
  useEffect(() => {
    if (phase !== "ready" || !manager || collected.current) return;
    const timer = setTimeout(() => {
      collected.current = true;
      void manager.collectGarbage().then(result => {
        if (result.status === "rejected") appLog("warn", "resources.garbage-collection-failed", { failure: result.failure });
      });
    }, 10_000);
    return () => clearTimeout(timer);
  }, [phase, manager]);
  const visible = phase === "ready";
  const navigation = useMemo(() => ({ visible, returnToTitle }),
    [visible, returnToTitle]);
  useEffect(() => {
    if (phase === "loading" && !error) return originalLoading.hold("network", {}).release;
  }, [phase, error]);
  return <>
    {manager && <div style={{ position: "absolute", inset: 0, visibility: visible ? "visible" : "hidden", opacity: visible ? 1 : 0 }} inert={phase !== "ready"}>
      <StartupBoundary key={attempt} failed={failed}><Suspense fallback={null}>
        <TitleNavigationContext.Provider value={navigation}>
          <PreparedApplication manager={manager} readiness={phase === "loading" ? readiness : null} />
        </TitleNavigationContext.Provider>
      </Suspense></StartupBoundary>
    </div>}
    {(phase === "title" || phase === "loading") && <div inert={phase === "loading"}><TitleScreen onEnter={enter} /></div>}
    {indicatorManager && <ApplicationResourceProvider manager={indicatorManager}><Suspense fallback={null}><LoadingIndicators /></Suspense></ApplicationResourceProvider>}
    <DownloadOverlay />
    {phase === "loading" && error && <Suspense fallback={null}>
      <StartupResourceDialog error={error} onRetry={retry}
        {...offersNewProject ? { title: "错误", onConfirm: () => void startNewProject() } : {}} />
    </Suspense>}
  </>;
}
