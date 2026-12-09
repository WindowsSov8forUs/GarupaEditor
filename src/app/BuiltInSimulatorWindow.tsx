import { appLog, flushLogs } from "../logging/applicationLogger";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { installProductionAutonomousSimulatorPlatform } from "../simulator/platform/platformComposition";
import type { AutonomousSimulatorPlatformCapabilities } from "../simulator/platform/platformComposition";
import { launchSimulatorModule } from "../simulator/public";
import { buildSimulatorLaunchRequest } from "./simulator/buildSimulatorLaunchRequest";
import { createBrowserAudioContextCapability } from "./simulator/browserAudioContextCapability";
import { createBrowserSimulatorPlatform } from "./simulator/browserSimulatorPlatform";
import {
  BrowserSimulatorLaunchDependencyError,
  BrowserSimulatorLaunchOwner,
  type BrowserSimulatorLaunchPlatformOwner,
  type BrowserSimulatorLaunchState,
} from "./simulator/browserSimulatorLaunchOwner";
import { SnapshotSimulatorResourceCapability } from "./simulator/snapshotSimulatorResourceCapability";
import { useSimulatorLoading } from "./simulator/SimulatorLoadingBoundary";
import {
  SIMULATOR_WINDOW_CLOSED_EVENT,
  SIMULATOR_WINDOW_PAYLOAD_EVENT,
  SIMULATOR_WINDOW_READY_EVENT,
  type SimulatorLaunchTransportDescriptor,
  type SimulatorWindowPayloadEnvelope,
} from "./simulator/transportContracts";
import {
  isMobileRuntime,
  leaveMobileOverlayRoute,
  readMobileRoutePayload,
  removeMobileRoutePayload,
} from "./mobileRuntime";
import "../App.css";
import { OverlayDialogModal } from "../components/OverlayDialogModal";

const INITIAL_LAUNCH_STATE: BrowserSimulatorLaunchState = Object.freeze({
  phase: "waiting-descriptor",
  failure: null,
});

function routeRequestId(): string {
  const hash = window.location.hash ?? "";
  const query = hash.indexOf("?");
  if (query < 0) return "";
  return new URLSearchParams(hash.slice(query + 1)).get("request") ?? "";
}

function BuiltInSimulatorWindow() {
  const manager = useApplicationResourceManager();
  const loading = useSimulatorLoading();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ownerRef = useRef<BrowserSimulatorLaunchOwner | null>(null);
  const [descriptor, setDescriptor] = useState<SimulatorLaunchTransportDescriptor | null>(null);
  const [launchState, setLaunchState] = useState<BrowserSimulatorLaunchState>(INITIAL_LAUNCH_STATE);
  const [transportFailure, setTransportFailure] = useState<string | null>(null);
  // On a mobile route this window is a layer over the editor in the same document: its dialog mounts here, inside it.
  const [pageRoot, setPageRoot] = useState<HTMLElement | null>(null);
  const requestId = routeRequestId();
  const mobile = isMobileRuntime();

  useEffect(() => { loading.report("module"); }, [loading]);
  // Only a transport failure keeps this window for its overlay; a rejected or closed launch leaves
  // the host at once, so presenting it would only flash an empty window over the opener.
  useEffect(() => {
    if (transportFailure !== null) loading.finish();
  }, [loading, transportFailure]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void | Promise<void>) | null = null;
    void (async () => {
      if (requestId.length === 0) throw new Error("缺少播放器请求标识。");
      if (mobile) {
        const envelope = readMobileRoutePayload<SimulatorWindowPayloadEnvelope>(requestId);
        if (envelope?.requestId !== requestId || envelope.descriptor?.requestId !== requestId) {
          throw new Error("移动端播放器快照不可用。");
        }
        removeMobileRoutePayload(requestId);
        if (!disposed) setDescriptor(envelope.descriptor);
        return;
      }
      const current = getCurrentWebviewWindow();
      unlisten = await current.listen<SimulatorWindowPayloadEnvelope>(SIMULATOR_WINDOW_PAYLOAD_EVENT, (event) => {
        const envelope = event.payload;
        if (
          disposed || ownerRef.current !== null ||
          envelope?.requestId !== requestId || envelope.descriptor?.requestId !== requestId
        ) return;
        setDescriptor(envelope.descriptor);
      });
      await emit(SIMULATOR_WINDOW_READY_EVENT, { requestId, label: current.label });
    })().catch((error) => {
      appLog("error", "simulator.window.transport-failed", { error });
      if (!disposed) setTransportFailure(error instanceof Error ? error.message : String(error));
    });
    return () => {
      disposed = true;
      if (unlisten !== null) void unlisten();
    };
  }, [mobile, requestId]);

  useEffect(() => {
    if (
      descriptor === null || hostRef.current === null || ownerRef.current !== null ||
      transportFailure !== null
    ) return;
    const host = hostRef.current;
    const owner = new BrowserSimulatorLaunchOwner(
      requestId,
      descriptor,
      {
        async lockWindow() {
          if (mobile) return;
          const current = getCurrentWebviewWindow();
          await current.setResizable(false);
          if (await current.isResizable()) {
            throw dependencyFailure(
              "app.simulator.window-resize-lock-failed",
              "The independent Simulator window could not retain its frozen initial backing-store geometry.",
            );
          }
        },
        async openSnapshot(snapshotId) {
          const snapshot = await manager.acquireSnapshot(snapshotId);
          if (snapshot.status === "rejected") throw dependencyFailure(
            snapshot.failure.capability,
            snapshot.failure.boundary,
          );
          return snapshot.value;
        },
        buildRequest: buildSimulatorLaunchRequest,
        createAudio: createBrowserAudioContextCapability,
        async createPlatform(audioContext, snapshot): Promise<BrowserSimulatorLaunchPlatformOwner> {
          loading.report("media");
          const resources = new SnapshotSimulatorResourceCapability(snapshot);
          const platform = await createBrowserSimulatorPlatform({
            host,
            audioContext,
            resources: {
              async acquire(requirements) {
                const result = await resources.acquire(requirements);
                if (result.status === "accepted") loading.report("lease");
                return result;
              },
            },
            safeArea: mobile ? "css-safe-area" : "full-surface",
            onLifecycleState: () => {},
            onRenderPreparationProgress: (completed, total) => loading.report("rendering", completed / total),
            beginResultPreparation: loading.beginResult,
            onPresentationReady: () => flushSync(() => {
              loading.report("presentation");
              loading.finish();
            }),
          });
          loading.report("platform");
          return platform;
        },
        validatePlatform(platformOwner) {
          const platform = platformOwner.platform as AutonomousSimulatorPlatformCapabilities;
          const initialSurface = platform.graphics.readSurfaceState();
          if (mobile && initialSurface.viewportWidth < initialSurface.viewportHeight) {
            throw dependencyFailure(
              "app.simulator.mobile-portrait-initial-surface",
              "请将设备横屏后再开始演出。",
            );
          }
        },
        installPlatform(platformValue) {
          const installed = installProductionAutonomousSimulatorPlatform(
            platformValue as AutonomousSimulatorPlatformCapabilities,
          );
          if (installed.status === "rejected") throw dependencyFailure(
            installed.failure.capability,
            installed.failure.boundary,
          );
        },
        launch: launchSimulatorModule,
        async publishClosed(result) {
          appLog("info", "simulator.window.closed", { result });
          await emit(SIMULATOR_WINDOW_CLOSED_EVENT, { requestId, ...result });
        },
        async leaveHost() {
          await flushLogs();
          if (mobile) leaveMobileOverlayRoute();
          else await getCurrentWebviewWindow().close();
        },
      },
      setLaunchState,
    );
    ownerRef.current = owner;
    void owner.begin();
  }, [descriptor, loading, manager, mobile, requestId, transportFailure]);

  useEffect(() => () => {
    const owner = ownerRef.current;
    ownerRef.current = null;
    if (owner !== null) void owner.dispose();
  }, []);

  // The click prompt must be on screen while the launch waits for it (see SimulatorLoadingBoundary).
  const awaitingActivation = launchState.phase === "awaiting-host-activation";
  useEffect(() => { if (awaitingActivation) return loading.awaitActivation(); }, [awaitingActivation, loading]);

  const activateAudioFromPointer = useCallback(() => {
    const pending = ownerRef.current?.activateFromPointer();
    if (pending !== undefined) void pending;
  }, []);

  const leavePlayer = useCallback(async () => {
    const owner = ownerRef.current;
    if (owner !== null) {
      await owner.requestExit();
      return;
    }
    await emit(SIMULATOR_WINDOW_CLOSED_EVENT, {
      requestId,
      status: transportFailure === null ? "closed" : "rejected",
      reason: transportFailure === null ? "user-closed" : null,
      capability: transportFailure === null ? null : "app.simulator.transport-failed",
      boundary: transportFailure,
    });
    if (mobile) leaveMobileOverlayRoute();
    else await getCurrentWebviewWindow().close();
  }, [mobile, requestId, transportFailure]);

  const overlay = renderOverlay(
    launchState,
    transportFailure,
    activateAudioFromPointer,
    () => { void leavePlayer(); },
    mobile,
    pageRoot,
  );
  return (
    <main ref={setPageRoot} style={{ width: "100vw", height: "100vh", overflow: "hidden", position: "relative" }}>
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
      {overlay}
    </main>
  );
}

function renderOverlay(
  state: BrowserSimulatorLaunchState,
  transportFailure: string | null,
  onActivationPointer: () => void,
  onLeave: () => void,
  mobile: boolean,
  pageRoot: HTMLElement | null,
) {
  const backdropStyle = preparationOverlayStyle;
  if (state.phase === "running" || state.phase === "closing") return null;
  if (state.phase === "awaiting-host-activation") {
    return (
      <section
        onPointerDown={onActivationPointer}
        style={{ ...backdropStyle, cursor: "pointer", touchAction: "none" }}
      >
        <p style={preparationTextStyle}>点击任意位置继续</p>
      </section>
    );
  }
  const failure = transportFailure === null ? state.failure : {
    capability: "app.simulator.transport-failed",
    boundary: transportFailure,
  };
  if (state.phase === "rejected" || failure !== null) {
    return (
      <section style={backdropStyle}>
        {/* The capability and boundary are in the log (simulator.launch.phase, simulator.window.transport-failed). */}
        <OverlayDialogModal dialog={{ tone: "error", message: "演出无法启动，请返回重试。" }}
          onConfirm={onLeave} onCancel={onLeave} container={mobile ? pageRoot : undefined} />
      </section>
    );
  }
  if (state.phase === "closed" || state.phase === "disposed") return null;
  return null;
}

function dependencyFailure(capability: string, boundary: string): BrowserSimulatorLaunchDependencyError {
  return new BrowserSimulatorLaunchDependencyError(capability, boundary);
}

const preparationOverlayStyle = Object.freeze({
  position: "absolute",
  inset: 0,
  display: "grid",
  placeItems: "center",
  backgroundColor: "#fff",
  color: "#505050",
  zIndex: 20,
} as const);
const preparationTextStyle = Object.freeze({ margin: "0 0 16px", textAlign: "center" } as const);
export default BuiltInSimulatorWindow;
