import { AudioSample, AudioSampleSource, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget, canEncodeAudio,
  type StreamTargetChunk } from "mediabunny";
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
import { describeEncoderHardware, encoderAcceleration, encoderUsable, listRecordingEncoders, probeVideoEncoders,
  readEncoderHardware, type VideoEncoderKind } from "./videoEncoderChoice";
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
  const fps = options.fps;
  // Checked before asking where to save: a device that cannot encode the video at this size, or its sound, is told at
  // once rather than after the whole run.
  const encoder = options.encoder;
  if (encoder === null) throw new UserFacingError("当前设备没有可用于录制的编码器。");
  const [support, aac] = await Promise.all([probeVideoEncoders(options.width, options.height, fps),
    canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: SAMPLE_RATE, quality: QUALITY_HIGH }).catch(() => false)]);
  if (!encoderUsable(encoder, support)) throw new UserFacingError("当前编码器不支持所选质量，请在「录制设定」中选择其他质量。");
  if (!aac) throw new UserFacingError("当前设备不支持录制所需的音频编码（AAC）。");
  const file = await VideoExportFile.open(options.fileName);
  if (file === null) return null;
  options.onDestinationChosen?.();
  // Android: the screen stays on while recording (a screen that goes off loses the drawing surface).
  const device = (window as unknown as { GarupaDevice?: { keepScreenOn?(on: boolean): void } }).GarupaDevice;
  device?.keepScreenOn?.(true);
  let written = 0, finished = false;
  let releaseSnapshot: (() => Promise<void>) | null = null;
  let graphics: ExportGraphicsSurface | null = null;
  let owner: ReturnType<typeof createExportPlatform> | null = null;
  let output: Output | null = null;
  let soundtrackClock: ExportAudioClock | null = null;
  try {
    const lease = await manager.acquireSnapshot(descriptor.snapshotId);
    if (lease.status === "rejected") throw new Error(`${lease.failure.capability}: ${lease.failure.boundary}`);
    const snapshot = lease.value;
    releaseSnapshot = () => snapshot.release();
    const request = await buildSimulatorLaunchRequest(descriptor, snapshot);
    graphics = await ExportGraphicsSurface.create(options.width, options.height);
    // The encoder is asked for by kind rather than left to the WebView, so the log says which one wrote the video.
    // Full names: the GPU drawing the frames (WebGL's name), and the machine's CPU, GPUs and H.264 encoders.
    appLog("info", "video-export.encoder", { width: options.width, height: options.height, fps, gpu: graphics.gpuName(),
      hardware: support.hardware, software: support.software, used: encoder,
      usedName: (await listRecordingEncoders()).find(option => option.kind === encoder)?.label ?? null,
      machine: describeEncoderHardware(await readEncoderHardware()) });
    const audio = new ExportAudioClock(SAMPLE_RATE, options.chartEndSeconds, OPENING_AND_EXIT_SECONDS);
    soundtrackClock = audio;
    // Written as it is encoded; the index goes at the end of the file (a local file needs no fast start).
    const counted = new WritableStream<StreamTargetChunk>({
      write: async (chunk) => {
        await file.write(chunk);
        written = Math.max(written, chunk.position + chunk.data.byteLength);
      },
    });
    output = new Output({ format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(counted, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
    const video = new CanvasSource(graphics.canvas, { codec: "avc", quality: QUALITY_HIGH, keyFrameInterval: 2,
      hardwareAcceleration: encoderAcceleration(encoder),
      onEncoderConfig: (config: VideoEncoderConfig) => appLog("info", "video-export.encoder-config", { codec: config.codec,
        hardwareAcceleration: config.hardwareAcceleration, bitrateMode: config.bitrateMode, bitrate: config.bitrate,
        framerate: config.framerate }) });
    output.addVideoTrack(video, { frameRate: fps });
    const soundtrack = new AudioSampleSource({ codec: "aac", quality: QUALITY_HIGH });
    output.addAudioTrack(soundtrack);
    // The sound is encoded as it is rendered, beside the picture (see ExportAudioClock).
    audio.sink = async (planes, frameOffset) => {
      const length = planes[0]!.length;
      const data = new Float32Array(length * planes.length);
      planes.forEach((plane, channel) => data.set(plane, channel * length));
      const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: planes.length, sampleRate: SAMPLE_RATE,
        timestamp: frameOffset / SAMPLE_RATE });
      try { await soundtrack.add(sample); } finally { sample.close(); }
    };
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
    // A failure the export itself recorded (the drawing context lost in the opening) says more than the boundary.
    if (launched.status === "rejected") throw owner.clock.failure ?? new Error(`${launched.failure.capability}: ${launched.failure.boundary}`);
    const report = await Promise.race([launched.closed, owner.failed.catch((error: unknown) => {
      // Its frames stopped before it could close: the run cannot be closed from here and is left as it is.
      appLog("error", "video-export.run-not-released", { error });
      throw error;
    })]);
    appLog("info", "video-export.run-closed", { reason: report.reason, failure: report.failure });
    if (options.signal?.aborted) return null;
    if (owner.clock.failure !== null) throw owner.clock.failure;
    if (report.failure !== null) throw new Error(`${report.failure.capability}: ${report.failure.boundary}`);
    const end = owner.clock.endSeconds;
    if (end === null) throw new Error("The run closed before reaching the result screen.");
    await audio.finish(end);
    video.close();
    soundtrack.close();
    // 取消 still counts while the last frames are encoded and the file is closed: nothing is kept or reported saved.
    if (options.signal?.aborted) return null;
    await output.finalize();
    if (options.signal?.aborted) return null;
    const path = await file.finish();
    finished = true;
    const result = { path, bytes: written, frames: owner.clock.frames, seconds: end, elapsedMilliseconds: performance.now() - started };
    appLog("info", "video-export.complete", { frames: result.frames, seconds: end, bytes: written, elapsedMilliseconds: result.elapsedMilliseconds });
    return result;
  } finally {
    device?.keepScreenOn?.(false);
    if (!finished) {
      // A cancelled or failed run closes its encoders too (a hardware encoder session each), not only the file.
      const open = output as Output | null;
      if (open !== null && (open.state === "started" || open.state === "finalizing")) {
        await open.cancel().catch((error: unknown) => appLog("warn", "video-export.cancel-output-failed", { error }));
      }
      await file.abort();
    }
    // The render context (its whole-length buffer) and any samples not sent go now, done or not.
    soundtrackClock?.release();
    owner?.dispose();
    graphics?.dispose();
    await releaseSnapshot?.();
  }
}
