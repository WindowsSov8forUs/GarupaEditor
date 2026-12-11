import { Application, type Container } from "pixi.js";
import { appLog } from "../../logging/applicationLogger";
import { UserFacingError } from "../../services/userFacingError";
import { installPixiFlashBlend } from "../../simulator/backends/pixi/pixiFlashBlend";
import {
  installPixiLinearOutput,
  type PixiLinearOutputOwner,
} from "../../simulator/backends/pixi/pixiLinearColorPipeline";
import { assemblyAccepted, rejected, type SimulatorAssemblyResult } from "../../simulator/assembly/result";
import type {
  SimulatorGraphicsMount,
  SimulatorGraphicsSurface,
  SimulatorPreparationPresentation,
} from "../../simulator/platform/platformComposition";
import type { SimulatorSurfaceState } from "../../simulator/platform/surfaceContracts";

/** Runs one exported frame of the opening preparation: advance, draw, capture. Returns whether it has finished. */
export type ExportPreparationFrame = (advance: (deltaSeconds: number) => boolean) => Promise<boolean>;

/**
 * The video export's graphics: a canvas of exactly the requested pixels that is never shown. Nothing here runs on
 * its own; the export clock draws each frame (render) and runs the opening preparation frame by frame.
 */
export class ExportGraphicsSurface implements SimulatorGraphicsSurface {
  private readonly surface: SimulatorSurfaceState;
  private mountOwner: Container | null = null;
  private linearOutputOwner: PixiLinearOutputOwner | null = null;
  private readonly releaseFlashBlend: () => void;
  private preparation: SimulatorPreparationPresentation | null = null;
  /** Set by the export platform: how a preparation frame is advanced, drawn and captured. */
  runPreparationFrame: ExportPreparationFrame | null = null;
  /** Set when the system takes the drawing context (a driver reset, the app sent away on Android). */
  private lost = false;
  private readonly onContextLost = () => {
    this.lost = true;
    appLog("warn", "video-export.context-lost", {});
  };

  private constructor(private readonly app: Application, readonly canvas: HTMLCanvasElement) {
    this.releaseFlashBlend = installPixiFlashBlend(app.renderer);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    const width = canvas.width, height = canvas.height;
    this.surface = Object.freeze({ revision: 0, viewportWidth: width, viewportHeight: height,
      safeArea: Object.freeze({ x: 0, y: 0, width, height }), origin: "bottom-left" as const });
  }

  static async create(width: number, height: number): Promise<ExportGraphicsSurface> {
    const app = new Application();
    await app.init({
      width, height, resolution: 1, autoDensity: false, antialias: true, backgroundAlpha: 1, background: 0x000000,
      autoStart: false, roundPixels: false, preference: "webgl",
      // The frame is read back right after it is drawn; keep it until then.
      preserveDrawingBuffer: true,
    });
    const canvas = app.canvas;
    if (canvas.width !== width || canvas.height !== height) {
      app.destroy({ removeView: true });
      appLog("error", "video-export.canvas-size-unsupported", { actual: [canvas.width, canvas.height], requested: [width, height] });
      throw new UserFacingError("所选录制分辨率超出当前设备支持上限，请调低分辨率后重试。");
    }
    return new ExportGraphicsSurface(app, canvas);
  }

  readSurfaceState(): SimulatorSurfaceState { return this.surface; }

  /** The graphics card the frames are drawn on, as WebGL names it (for the log). */
  gpuName(): string | null {
    const gl = (this.app.renderer as unknown as { gl?: WebGLRenderingContext }).gl;
    if (!gl) return null;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  presentPreparation(root: Container, advance: (deltaSeconds: number) => boolean): SimulatorPreparationPresentation {
    if (this.preparation !== null) throw new Error("A preparation presentation is already active.");
    const runFrame = this.runPreparationFrame;
    if (runFrame === null) throw new Error("The export clock is not attached to the graphics surface.");
    const output = installPixiLinearOutput(root, this.canvas.width, this.canvas.height);
    this.app.stage.addChild(root);
    let stopped = false;
    let resolveReady!: () => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const owner: SimulatorPreparationPresentation = {
      ready,
      stop: () => {
        if (stopped) return;
        stopped = true;
        rejectReady(new Error("Preparation presentation stopped before readiness."));
        output.dispose();
        root.removeChildren();
        root.removeFromParent();
        root.destroy({ children: false });
        if (this.preparation === owner) this.preparation = null;
      },
    };
    this.preparation = owner;
    // Frame by frame on the export clock until the opening reports it has finished. The frames after that, which a
    // window keeps drawing while the rest of the resources load, are not part of the video.
    void (async () => {
      try {
        while (!stopped) {
          if (await runFrame(advance)) { resolveReady(); return; }
        }
      } catch (error) {
        rejectReady(error);
        owner.stop();
      }
    })();
    return owner;
  }

  mount(_sessionId: string, sceneRoot: Container): SimulatorAssemblyResult<SimulatorGraphicsMount> {
    if (this.mountOwner !== null || sceneRoot.destroyed) {
      return rejected("launch-failed", "simulator.export.graphics-invalid-mount", "Export graphics accepts one live combined scene root exactly once.");
    }
    this.mountOwner = sceneRoot;
    this.linearOutputOwner = installPixiLinearOutput(sceneRoot, this.canvas.width, this.canvas.height);
    this.app.stage.addChild(sceneRoot);
    let disposed = false;
    return assemblyAccepted(Object.freeze({
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (this.mountOwner === sceneRoot) this.mountOwner = null;
        this.linearOutputOwner?.dispose();
        this.linearOutputOwner = null;
        if (sceneRoot.parent === this.app.stage) this.app.stage.removeChild(sceneRoot);
      },
    }));
  }

  /** Frames drawn after the context is lost would be black: the recording stops instead. */
  render(): void {
    if (this.lost) throw new UserFacingError("画面渲染被系统中断，录制已停止。");
    this.app.render();
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.preparation?.stop();
    this.mountOwner = null;
    this.linearOutputOwner?.dispose();
    this.linearOutputOwner = null;
    this.releaseFlashBlend();
    this.app.destroy({ removeView: true }, { children: false, texture: false, textureSource: false });
  }
}
