import { assemblyAccepted, rejected, type SimulatorAssemblyResult } from "../../simulator/assembly/result";
import type { SimulatorResultPreparation } from "../../simulator/host/resultPresentation";
import type { AutonomousSimulatorPlatformCapabilities } from "../../simulator/platform/platformComposition";
import { releaseProductionAutonomousSimulatorPlatform } from "../../simulator/platform/platformComposition";
import type { SimulatorResourceCapability } from "../../simulator/platform/resourceContracts";
import type { SimulatorSurfaceState } from "../../simulator/platform/surfaceContracts";
import type { SimulatorTimelineControlState } from "../../simulator/host/portableReplaySession";
import type {
  SimulatorFrameScheduler,
  SimulatorFrameSubscription,
  SimulatorRuntimeCommand,
  SimulatorRuntimeInputBatch,
  SimulatorRuntimeInputSource,
} from "../../simulator/runtime/contracts";
import { ExportAudioClock } from "./exportAudio";
import { ExportGraphicsSurface } from "./exportGraphicsSurface";
import { PixiMvExportBackend } from "../../simulator/backends/pixi/pixiMvExportBackend";

/** Hands one drawn frame to the encoder; resolves when the encoder can take the next. */
export type ExportFrameSink = (timestampSeconds: number, durationSeconds: number) => Promise<void>;

/** After the result screen is requested, the frames the run may take to close (it draws none of them). */
const CLOSING_FRAME_LIMIT = 600;

/**
 * One clock for the whole video: every frame, opening or play, advances the game by one frame time, is drawn,
 * handed to the encoder, and then the soundtrack is rendered up to the next frame. Video frame n is at n / fps.
 */
class ExportClock {
  frames = 0;
  ended = false;
  endSeconds: number | null = null;
  failure: unknown = null;

  /** The run's MV, once the run has created it. */
  movie: PixiMvExportBackend | null = null;

  constructor(
    readonly fps: number,
    private readonly graphics: ExportGraphicsSurface,
    private readonly audio: ExportAudioClock,
    private readonly sink: ExportFrameSink,
    private readonly onFrame: (frames: number, seconds: number) => void,
  ) {}

  get seconds(): number { return this.frames / this.fps; }

  /** The game delta of the next frame: none for the first one drawn, as a window draws its first frame at once. */
  delta(first: boolean): number { return first ? 0 : Math.fround(1 / this.fps); }

  async emit(): Promise<void> {
    if (this.ended) return;
    await this.movie?.advanceFrame(1 / this.fps);
    this.graphics.render();
    await this.sink(this.seconds, 1 / this.fps);
    this.frames++;
    this.onFrame(this.frames, this.seconds);
    await this.audio.advanceTo(this.seconds);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.endSeconds = this.seconds;
  }
}

class ExportScheduler implements SimulatorFrameScheduler {
  private stopped = true;
  private generation = 0;

  constructor(
    private readonly clock: ExportClock,
    private readonly preparationIdle: () => Promise<void>,
    private readonly close: () => void,
    private readonly fail: (error: unknown) => void,
  ) {}

  start(consumer: (tick: { sequence: number; deltaTimeSeconds: number }) => Promise<void>): SimulatorAssemblyResult<SimulatorFrameSubscription> {
    if (!this.stopped) return rejected("launch-failed", "simulator.export.scheduler-already-started", "The export scheduler starts once per run.");
    this.stopped = false;
    const generation = ++this.generation;
    const live = () => !this.stopped && generation === this.generation;
    // As in a window: the runtime counts itself running only once start() has returned.
    queueMicrotask(() => void (async () => {
      try {
        await this.preparationIdle();
        let sequence = 0, closingFrames = 0;
        while (live()) {
          const first = sequence === 0;
          await consumer(Object.freeze({ sequence: sequence++, deltaTimeSeconds: this.clock.delta(first) }));
          if (!live()) break;
          if (!this.clock.ended) {
            try { await this.clock.emit(); }
            catch (error) {
              // Nothing more is drawn; the run still takes its frames to read the close and end.
              this.clock.failure ??= error;
              this.clock.end();
              this.close();
            }
          } else if (++closingFrames > CLOSING_FRAME_LIMIT) {
            this.fail(new Error(`The run did not close within ${CLOSING_FRAME_LIMIT} frames.`));
            break;
          }
          // Encoder backpressure aside, give the page a turn (progress, cancellation).
          if (sequence % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
      } catch (error) {
        this.fail(error);
      }
    })());
    return assemblyAccepted(Object.freeze({ stop: () => { if (generation === this.generation) this.stopped = true; } }));
  }

  resetClock(): void {}
  dispose(): void { this.stopped = true; this.generation++; }
}

class ExportInputSource implements SimulatorRuntimeInputSource {
  private readonly commands: SimulatorRuntimeCommand[] = [];
  private disposed = false;

  close(): void { this.commands.push({ kind: "user-close" }); }

  consume(_sequence: number, _control: SimulatorTimelineControlState, surface: SimulatorSurfaceState): SimulatorAssemblyResult<SimulatorRuntimeInputBatch> {
    if (this.disposed) return rejected("launch-failed", "simulator.export.input-disposed", "Disposed export input publishes no frames.");
    return assemblyAccepted(Object.freeze({
      surfaceRevision: surface.revision,
      manualFrame: Object.freeze({ touches: Object.freeze([]) }),
      hardwareBack: false,
      commands: Object.freeze(this.commands.splice(0)),
    }));
  }

  dispose(): void { this.disposed = true; }
}

export interface ExportPlatformOwner {
  readonly platform: AutonomousSimulatorPlatformCapabilities;
  readonly clock: { readonly frames: number; readonly endSeconds: number | null; readonly failure: unknown };
  /** Rejects when the run can no longer close by itself (its frames stopped); the export stops waiting for it. */
  readonly failed: Promise<never>;
  /** Ends the run early (cancel): no more frames are drawn and the run is asked to close. */
  requestClose(): void;
  dispose(): void;
}

export function createExportPlatform(input: {
  readonly fps: 60 | 120;
  readonly graphics: ExportGraphicsSurface;
  readonly audio: ExportAudioClock;
  readonly resources: SimulatorResourceCapability;
  readonly sink: ExportFrameSink;
  readonly onFrame: (frames: number, seconds: number) => void;
}): ExportPlatformOwner {
  const clock = new ExportClock(input.fps, input.graphics, input.audio, input.sink, input.onFrame);
  const exportInput = new ExportInputSource();
  let preparationRunning: Promise<void> = Promise.resolve();
  let preparationFirst = true;
  let releasePreparation: (() => void) | null = null;
  input.graphics.runPreparationFrame = async (advance) => {
    if (releasePreparation === null) {
      let release!: () => void;
      preparationRunning = new Promise<void>(resolve => { release = resolve; });
      releasePreparation = release;
    }
    try {
      const complete = advance(clock.delta(preparationFirst));
      preparationFirst = false;
      await clock.emit();
      if (complete) { releasePreparation(); releasePreparation = null; }
      return complete;
    } catch (error) {
      // Kept as the run's failure, so the export reports it (a lost drawing context) rather than the launch boundary.
      clock.failure ??= error;
      releasePreparation?.(); releasePreparation = null;
      throw error;
    }
  };
  let fail!: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const scheduler = new ExportScheduler(clock, () => preparationRunning, () => exportInput.close(), (error) => {
    clock.failure ??= error;
    fail(error);
  });
  const platform: AutonomousSimulatorPlatformCapabilities = Object.freeze({
    resources: input.resources,
    audioContext: input.audio.facade,
    graphics: input.graphics,
    scheduler,
    input: exportInput,
    requestTargetFrameRate(value: 60 | 120) {
      if (value !== input.fps) clock.failure ??= new Error(`The run asked for ${value} fps; the export draws ${input.fps}.`);
    },
    publishLifecycleState() {},
    createMovieBackend(...[layout, background]: Parameters<NonNullable<AutonomousSimulatorPlatformCapabilities["createMovieBackend"]>>) {
      const movie = new PixiMvExportBackend(layout, background);
      clock.movie = movie;
      return movie;
    },
    beginResultPreparation(): SimulatorResultPreparation {
      // The video ends where the result screen would begin (after the exit); the run is then closed.
      clock.end();
      exportInput.close();
      return { ready: Promise.resolve(), report: async () => {}, finish() {} };
    },
  });
  return Object.freeze({
    platform,
    clock,
    failed,
    requestClose() { clock.end(); exportInput.close(); },
    dispose() {
      releaseProductionAutonomousSimulatorPlatform(platform);
      exportInput.dispose();
      scheduler.dispose();
    },
  });
}
