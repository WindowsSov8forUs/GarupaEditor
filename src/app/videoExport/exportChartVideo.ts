import { AudioBufferSource, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget, type StreamTargetChunk } from "mediabunny";
import { appLog } from "../../logging/applicationLogger";
import { UserFacingError } from "../../services/userFacingError";
import type { ApplicationResourceManager } from "../../resources/applicationResourceManager";
import { installProductionAutonomousSimulatorPlatform } from "../../simulator/platform/platformComposition";
import { launchSimulatorModule } from "../../simulator/public";
import { buildSimulatorLaunchRequest } from "../simulator/buildSimulatorLaunchRequest";
import { SnapshotSimulatorResourceCapability } from "../simulator/snapshotSimulatorResourceCapability";
import type { SimulatorLaunchTransportDescriptor } from "../simulator/transportContracts";
import { ExportAudioClock } from "./exportAudio";
import { ExportGraphicsSurface } from "./exportGraphicsSurface";
import { createExportPlatform } from "./exportPlatform";
import { describeEncoderHardware, listRecordingEncoders, probeVideoEncoders, readEncoderHardware, type VideoEncoderKind }
  from "./videoEncoderChoice";
import { VideoExportFile } from "./videoFile";

export interface ChartVideoExportOptions {
  readonly width: number;
  readonly height: number;
  /** The frame rate of the run and of the video: the 游玩 setting (60 or 120). */
  readonly fps: 60 | 120;
  /**
   * The chart's last note in song time. The soundtrack buffer is as long as the longer of it and the decoded BGM,
   * plus room for the opening and the exit (a chart longer than its BGM plays on until its last note is judged).
   */
  readonly chartEndSeconds: number;
  /** The file name offered (desktop) or given (Android). */
  readonly fileName: string;
  /** The encoder chosen in 系统设置 (null when this device has none). */
  readonly encoder: VideoEncoderKind | null;
  readonly onProgress?: (frames: number, seconds: number) => void;
  /** The destination is open and the recording begins (on desktop, once the user has chosen where to save it). */
  readonly onDestinationChosen?: () => void;
  /** Cancels the export: the run is closed and the file removed; the export then resolves with null. */
  readonly signal?: AbortSignal;
}

export interface ChartVideoExportResult {
  /** Where the video was written (on Android, the staged copy for the system "save as"). */
  readonly path: string;
  readonly bytes: number;
  readonly frames: number;
  readonly seconds: number;
  readonly elapsedMilliseconds: number;
}

/** Room for the opening before the song and the exit after it. */
const OPENING_AND_EXIT_SECONDS = 60;
const SAMPLE_RATE = 48000;

/**
 * Plays the chart automatically, from the opening to the exit (not the result screen), off screen at a fixed frame
 * rate, and writes it as an MP4 (H.264 + AAC). The run follows the settings the descriptor was built with.
 * Resolves with null when the user cancels choosing the destination or cancels the export (options.signal).
 */
export async function exportChartVideo(
  manager: ApplicationResourceManager,
  descriptor: SimulatorLaunchTransportDescriptor,
  options: ChartVideoExportOptions,
): Promise<ChartVideoExportResult | null> {
  const started = performance.now();
  const file = await VideoExportFile.open(options.fileName);
  if (file === null) return null;
  options.onDestinationChosen?.();
  let written = 0, finished = false;
  const fps = options.fps;
  const lease = await manager.acquireSnapshot(descriptor.snapshotId);
  if (lease.status === "rejected") throw new Error(`${lease.failure.capability}: ${lease.failure.boundary}`);
  const snapshot = lease.value;
  let graphics: ExportGraphicsSurface | null = null;
  let owner: ReturnType<typeof createExportPlatform> | null = null;
  try {
    const request = await buildSimulatorLaunchRequest(descriptor, snapshot);
    graphics = await ExportGraphicsSurface.create(options.width, options.height);
    // The encoder is asked for by kind rather than left to the WebView, so the log says which one wrote the video.
    const support = await probeVideoEncoders(options.width, options.height, fps);
    const encoder = options.encoder;
    // Full names: the GPU drawing the frames (WebGL's name), and the machine's CPU, GPUs and H.264 encoders.
    appLog("info", "video-export.encoder", { width: options.width, height: options.height, fps, gpu: graphics.gpuName(),
      hardware: support.hardware, software: support.software, used: encoder,
      usedName: (await listRecordingEncoders()).find(option => option.kind === encoder)?.label ?? null,
      machine: describeEncoderHardware(await readEncoderHardware()) });
    if (encoder === null) throw new UserFacingError("当前设备没有可用于录制的编码器。");
    if (!support[encoder]) throw new UserFacingError("当前编码器不支持所选质量，请在「录制设定」中选择其他质量。");
    const audio = new ExportAudioClock(SAMPLE_RATE, options.chartEndSeconds, OPENING_AND_EXIT_SECONDS);
    // Written as it is encoded; the index goes at the end of the file (a local file needs no fast start).
    const counted = new WritableStream<StreamTargetChunk>({
      write: async (chunk) => {
        await file.write(chunk);
        written = Math.max(written, chunk.position + chunk.data.byteLength);
      },
    });
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(counted, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
    const video = new CanvasSource(graphics.canvas, { codec: "avc", quality: QUALITY_HIGH, keyFrameInterval: 2,
      hardwareAcceleration: encoder === "hardware" ? "prefer-hardware" : "prefer-software",
      onEncoderConfig: (config: VideoEncoderConfig) => appLog("info", "video-export.encoder-config", { codec: config.codec,
        hardwareAcceleration: config.hardwareAcceleration, bitrateMode: config.bitrateMode, bitrate: config.bitrate,
        framerate: config.framerate }) });
    output.addVideoTrack(video, { frameRate: fps });
    const soundtrack = new AudioBufferSource({ codec: "aac", quality: QUALITY_HIGH });
    output.addAudioTrack(soundtrack);
    await output.start();
    owner = createExportPlatform({
      fps, graphics, audio,
      resources: new SnapshotSimulatorResourceCapability(snapshot),
      sink: (timestamp, duration) => video.add(timestamp, duration),
      onFrame: (frames, seconds) => options.onProgress?.(frames, seconds),
    });
    const cancelOwner = owner;
    const cancel = () => cancelOwner.requestClose();
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) cancel();
    const installed = installProductionAutonomousSimulatorPlatform(owner.platform);
    if (installed.status === "rejected") throw new Error(`${installed.failure.capability}: ${installed.failure.boundary}`);
    const launched = await launchSimulatorModule(request);
    if (launched.status === "rejected") throw new Error(`${launched.failure.capability}: ${launched.failure.boundary}`);
    const report = await Promise.race([launched.closed, owner.failed]);
    appLog("info", "video-export.run-closed", { reason: report.reason, failure: report.failure });
    if (options.signal?.aborted) return null;
    if (owner.clock.failure !== null) throw owner.clock.failure;
    if (report.failure !== null) throw new Error(`${report.failure.capability}: ${report.failure.boundary}`);
    const end = owner.clock.endSeconds;
    if (end === null) throw new Error("The run closed before reaching the result screen.");
    await soundtrack.add(await audio.finish(end));
    video.close();
    soundtrack.close();
    await output.finalize();
    const path = await file.finish();
    finished = true;
    const result = { path, bytes: written, frames: owner.clock.frames, seconds: end, elapsedMilliseconds: performance.now() - started };
    appLog("info", "video-export.complete", { frames: result.frames, seconds: end, bytes: written, elapsedMilliseconds: result.elapsedMilliseconds });
    return result;
  } finally {
    if (!finished) await file.abort();
    owner?.dispose();
    graphics?.dispose();
    await snapshot.release();
  }
}
