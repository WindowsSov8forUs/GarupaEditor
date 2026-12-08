import { ALL_FORMATS, BlobSource, Input, VideoSampleSink, type VideoSample } from "mediabunny";
import { CanvasSource, Container, Graphics, type Mesh, type MeshGeometry, type Shader, Texture, TilingSprite } from "pixi.js";
import type {
  MovieBackendFault,
  MovieBackendSnapshot,
  MovieBackendState,
  MovieOperationResult,
  MovieResourceProfile,
  MoviePreparedResource,
  PreparedSessionMovieResource,
  SimulatorMovieBackend,
} from "../movieContracts";
import { movieAccepted, movieRejected, validateMoviePreparedResource, validateMovieResourceProfile } from "../movieValidation";
import type { OriginalMovieLayout } from "../../scene/originalSurfaceLayout";
import {
  createMovieMesh,
  destroyMovieMesh,
  ORIGINAL_MV_BACKGROUND_SIZE,
  ORIGINAL_MV_DARK_COVER_SIZE,
  PIXI_MV_LIVE_BACKGROUND_LABEL,
  PIXI_MV_LIVE_DARK_COVER_LABEL,
  PIXI_MV_LIVE_SPRITE_LABEL,
  PIXI_MV_LIVE_STAGE_LABEL,
} from "./pixiMvLiveBackend";

/**
 * The MV of a video export. The scene and its states are those of PixiMvLiveBackend, but nothing plays on its own:
 * the export clock calls advanceFrame once per video frame, which decodes the movie frame at that frame's movie time
 * (from where Play began, at the original movie's first frame) and then moves the movie time on by one frame. A
 * frame that decodes slowly therefore only slows the export, never the movie against the chart.
 */
export class PixiMvExportBackend implements SimulatorMovieBackend {
  readonly id = "pixi-mv-export";
  readonly stage = new Container({ label: PIXI_MV_LIVE_STAGE_LABEL, sortableChildren: false });

  private state: MovieBackendState = "unprepared";
  private sessionId: string | null = null;
  private profile: MovieResourceProfile | null = null;
  private prepared: MoviePreparedResource | null = null;
  private input: Input | null = null;
  private sink: VideoSampleSink | null = null;
  private frames: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private current: VideoSample | null = null;
  private upcoming: VideoSample | null = null;
  private drawnTimestamp: number | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private context2d: CanvasRenderingContext2D | null = null;
  private source: CanvasSource | null = null;
  private texture: Texture | null = null;
  private sprite: Mesh<MeshGeometry, Shader> | null = null;
  private spriteShader: Shader | null = null;
  private darkCover: Graphics | null = null;
  private background: TilingSprite | null = null;
  private backgroundVisible = false;
  private visible = false;
  private darkCoverVisible = false;
  private darkCoverAlpha = Math.fround(0);
  private firstFramePresented = false;
  private fault: MovieBackendFault | null = null;
  private running = false;
  /** Seconds into the file of the next frame to show. */
  private movieSeconds = 0;

  constructor(
    private readonly movieLayout: OriginalMovieLayout,
    private readonly backgroundTexture: Texture,
  ) {
    this.stage.eventMode = "none";
    this.stage.visible = false;
  }

  async prepare(sessionId: string, resource: PreparedSessionMovieResource): Promise<MovieOperationResult<void>> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.state !== "unprepared" || typeof sessionId !== "string" || sessionId.length === 0) {
      return this.reject("movie.export.invalid-prepare", "Export MV preparation requires one fresh session.");
    }
    const profile = validateMovieResourceProfile(resource.profile);
    if (profile.status !== "accepted") return profile;
    const prepared = validateMoviePreparedResource(resource.prepared, profile.value.container);
    if (prepared.status !== "accepted") return prepared;
    const video = prepared.value.resource;
    if (!(video instanceof HTMLVideoElement) || !video.src.startsWith("blob:")) {
      return movieRejected("movie-platform-unavailable", "movie.export.invalid-browser-resource",
        "The export decodes the movie from the Blob the browser preflight prepared.");
    }
    try {
      // The Blob URL names the movie the preflight prepared; reading it back gives that Blob, not a copy in the page.
      const blob = await (await fetch(video.src)).blob();
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (track === null || !(await track.canDecode())) {
        input.dispose();
        return movieRejected("movie-resource-decode", "movie.export.no-decodable-video-track",
          "The movie has no video track this platform's decoder can read.");
      }
      this.input = input;
      this.sink = new VideoSampleSink(track);
      const canvas = document.createElement("canvas");
      canvas.width = profile.value.width;
      canvas.height = profile.value.height;
      const context2d = canvas.getContext("2d", { alpha: false });
      if (context2d === null) throw new Error("no 2d context");
      context2d.fillStyle = "#000";
      context2d.fillRect(0, 0, canvas.width, canvas.height);
      this.canvas = canvas;
      this.context2d = context2d;
      this.source = new CanvasSource({ resource: canvas });
      this.texture = new Texture({ source: this.source, label: `${profile.value.logicalId}:export-texture` });
      const built = createMovieMesh(this.texture, this.movieLayout.width, this.movieLayout.height);
      this.sprite = built.mesh;
      this.spriteShader = built.shader;
      this.sprite.label = PIXI_MV_LIVE_SPRITE_LABEL;
      this.sprite.position.set(this.movieLayout.x, this.movieLayout.y);
      this.sprite.eventMode = "none";
      this.sprite.visible = false;
      const unit = this.movieLayout.unitPixels;
      const centerX = this.movieLayout.x + this.movieLayout.width / 2;
      const centerY = this.movieLayout.y + this.movieLayout.height / 2;
      const [backgroundWidth, backgroundHeight] = ORIGINAL_MV_BACKGROUND_SIZE;
      this.background = new TilingSprite({ texture: this.backgroundTexture, label: PIXI_MV_LIVE_BACKGROUND_LABEL,
        width: backgroundWidth * unit, height: backgroundHeight * unit });
      this.background.position.set(centerX - backgroundWidth * unit / 2, centerY - backgroundHeight * unit / 2);
      this.background.tileScale.set(unit, unit);
      this.background.tilePosition.set(0, (backgroundHeight % this.backgroundTexture.height) * unit);
      this.background.eventMode = "none";
      const [coverWidth, coverHeight] = ORIGINAL_MV_DARK_COVER_SIZE;
      this.darkCover = new Graphics({ label: PIXI_MV_LIVE_DARK_COVER_LABEL })
        .rect(centerX - coverWidth * unit / 2, centerY - coverHeight * unit / 2, coverWidth * unit, coverHeight * unit)
        .fill({ color: 0x000000 });
      this.darkCover.eventMode = "none";
      this.darkCover.visible = false;
      this.darkCover.alpha = 0;
      this.stage.addChild(this.background, this.sprite, this.darkCover);
    } catch {
      this.releaseOwners();
      return this.latchFault("movie.export.prepare-failed", "Export MV decoder, canvas texture and scene construction is atomic.");
    }
    this.sessionId = sessionId;
    this.profile = profile.value;
    this.prepared = prepared.value;
    this.movieSeconds = profile.value.resourceLeadInMilliseconds / 1000;
    this.backgroundVisible = true;
    this.refreshStageVisibility();
    this.state = "ready";
    return movieAccepted(undefined);
  }

  /**
   * One video frame: draws the movie frame at the movie time (when playing) and moves the movie time on by
   * `frameSeconds`. Reaching the end of the file ends the movie, as `ended` does in a window.
   */
  async advanceFrame(frameSeconds: number): Promise<void> {
    if (!this.running || this.profile === null || this.fault !== null) return;
    if (this.movieSeconds >= this.profile.durationSeconds) {
      this.running = false;
      this.state = "ended";
      this.applyVisibility(false);
      return;
    }
    try {
      await this.drawAt(this.movieSeconds);
    } catch {
      this.latchFault("movie.export.decode-failed", "A movie frame failed to decode during the export.");
      return;
    }
    if (this.state === "play-pending") {
      this.state = "playing";
      this.firstFramePresented = true;
    }
    this.movieSeconds += frameSeconds;
  }

  private async drawAt(seconds: number): Promise<void> {
    if (this.frames === null || (this.current !== null && seconds < this.current.timestamp)) {
      await this.restartFrames(seconds);
    }
    while (this.upcoming !== null && this.upcoming.timestamp <= seconds + 1e-6) {
      this.current?.close();
      this.current = this.upcoming;
      this.upcoming = await this.pull();
    }
    const frame = this.current;
    if (frame === null || frame.timestamp === this.drawnTimestamp) return;
    this.context2d!.drawImage(frame.toCanvasImageSource(), 0, 0, this.canvas!.width, this.canvas!.height);
    this.source!.update();
    this.drawnTimestamp = frame.timestamp;
  }

  private async restartFrames(seconds: number): Promise<void> {
    await this.closeFrames();
    this.frames = this.sink!.samples(seconds);
    this.current = await this.pull();
    this.upcoming = await this.pull();
  }

  private async pull(): Promise<VideoSample | null> {
    const next = await this.frames!.next();
    return next.done ? null : next.value;
  }

  private async closeFrames(): Promise<void> {
    this.current?.close();
    this.upcoming?.close();
    this.current = null;
    this.upcoming = null;
    this.drawnTimestamp = null;
    const frames = this.frames;
    this.frames = null;
    if (frames !== null) await frames.return(undefined);
  }

  play(): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.state !== "ready") return this.invalid("play", "ready");
    this.running = true;
    this.state = "play-pending";
    return movieAccepted(undefined);
  }

  pause(): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.state === "ended") return movieAccepted(undefined);
    if (this.state !== "playing" && this.state !== "play-pending") return this.invalid("pause", "playing or play-pending");
    this.running = false;
    this.state = "paused";
    return movieAccepted(undefined);
  }

  resume(): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.state === "ended") return movieAccepted(undefined);
    if (this.state !== "paused") return this.invalid("resume", "paused");
    this.running = true;
    this.state = this.firstFramePresented ? "playing" : "play-pending";
    return movieAccepted(undefined);
  }

  stop(): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.state === "unprepared") return this.invalid("stop", "prepared");
    this.running = false;
    this.state = "ended";
    this.applyVisibility(false);
    return movieAccepted(undefined);
  }

  seek(seconds: number): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.profile === null || !Number.isFinite(seconds) || seconds < 0 || seconds > this.profile.durationSeconds) {
      return this.reject("movie.export.invalid-seek", "Movie seek requires one prepared owner and a target inside the movie.");
    }
    this.movieSeconds = seconds;
    return movieAccepted(undefined);
  }

  setVisible(visible: boolean): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.sprite === null || (visible && (!this.firstFramePresented || this.state === "ended"))) {
      return this.reject("movie.export.invalid-visibility", "Movie visibility requires a presented first frame and a live movie.");
    }
    this.applyVisibility(visible);
    return movieAccepted(undefined);
  }

  setDarkCover(alpha: number, visible: boolean): MovieOperationResult<void> {
    const terminal = this.terminal<void>();
    if (terminal !== null) return terminal;
    if (this.darkCover === null || !Number.isFinite(alpha) || alpha < 0 || alpha > 1 || this.state === "unprepared") {
      return this.reject("movie.export.invalid-dark-cover", "The MV dark cover requires its prepared owner and a unit alpha.");
    }
    this.darkCoverAlpha = alpha;
    this.darkCoverVisible = visible;
    this.darkCover.alpha = alpha;
    this.darkCover.visible = visible;
    this.refreshStageVisibility();
    return movieAccepted(undefined);
  }

  publishSuppressedOutput(): MovieOperationResult<void> {
    return this.reject("movie.export.no-suppressed-output", "An export never suppresses the movie (it has no MoveTime).");
  }

  observe(): MovieOperationResult<MovieBackendSnapshot> {
    return this.terminal<MovieBackendSnapshot>() ?? movieAccepted(this.snapshot());
  }

  recordTerminalFault(capability: string, boundary: string): MovieOperationResult<never> {
    if (this.state === "disposed") return this.disposed();
    return this.latchFault(capability, boundary);
  }

  snapshot(): MovieBackendSnapshot {
    const prepared = this.state !== "unprepared" && this.state !== "disposed";
    return Object.freeze({
      state: this.state,
      sessionId: this.sessionId,
      logicalId: this.profile?.logicalId ?? null,
      resourceCount: this.prepared === null ? 0 as const : 1 as const,
      currentTimeSeconds: prepared ? this.movieSeconds : null,
      visible: this.visible,
      outputSuppressed: false,
      firstFramePresented: this.firstFramePresented,
      ended: this.state === "ended",
      muted: prepared ? true : null,
      loop: prepared ? false : null,
      stageParentAttached: this.stage.parent !== null,
      movieSpriteAlpha: this.sprite?.alpha ?? null,
      darkCoverVisible: this.darkCoverVisible,
      darkCoverAlpha: this.darkCoverAlpha,
      fault: this.fault === null ? null : Object.freeze({ ...this.fault }),
    });
  }

  dispose(): MovieOperationResult<void> {
    if (this.state === "disposed") return this.disposed();
    this.running = false;
    try { this.stage.removeFromParent(); } catch { /* cleanup continues */ }
    this.releaseOwners();
    try { this.prepared?.release(); } catch { /* cleanup continues */ }
    this.prepared = null;
    this.profile = null;
    this.sessionId = null;
    this.visible = false;
    this.darkCoverVisible = false;
    this.stage.visible = false;
    this.state = "disposed";
    return movieAccepted(undefined);
  }

  private releaseOwners(): void {
    void this.closeFrames().catch(() => {});
    try { this.darkCover?.destroy({ children: false }); } catch { /* cleanup continues */ }
    try { if (this.sprite !== null) destroyMovieMesh(this.sprite, this.spriteShader); } catch { /* cleanup continues */ }
    try { this.background?.destroy({ children: false }); } catch { /* cleanup continues */ }
    try { this.texture?.destroy(false); } catch { /* cleanup continues */ }
    try { this.source?.destroy(); } catch { /* cleanup continues */ }
    try { this.input?.dispose(); } catch { /* cleanup continues */ }
    this.darkCover = null;
    this.sprite = null;
    this.spriteShader = null;
    this.background = null;
    this.backgroundVisible = false;
    this.texture = null;
    this.source = null;
    this.input = null;
    this.sink = null;
    this.canvas = null;
    this.context2d = null;
  }

  private applyVisibility(value: boolean): void {
    this.visible = value;
    if (this.sprite !== null) this.sprite.visible = value;
    this.refreshStageVisibility();
  }
  private refreshStageVisibility(): void {
    this.stage.visible = this.backgroundVisible || this.visible || this.darkCoverVisible;
  }
  private terminal<T>(): MovieOperationResult<T> | null {
    if (this.state === "disposed") return this.disposed();
    if (this.fault !== null) return movieRejected("movie-backend-fault", this.fault.capability, this.fault.boundary);
    return null;
  }
  private latchFault(capability: string, boundary: string): MovieOperationResult<never> {
    if (this.fault === null) {
      this.fault = Object.freeze({ capability, boundary });
      this.state = "faulted";
      this.running = false;
      this.darkCoverVisible = false;
      if (this.darkCover !== null) this.darkCover.visible = false;
      this.backgroundVisible = false;
      this.applyVisibility(false);
    }
    return movieRejected("movie-backend-fault", this.fault.capability, this.fault.boundary);
  }
  private disposed<T = never>(): MovieOperationResult<T> {
    return movieRejected("terminal-disposed", "movie.lifecycle.terminal-disposed", "Disposed movie sessions reject before argument validation and are never reused.");
  }
  private invalid(operation: string, expected: string): MovieOperationResult<never> {
    return this.reject(`movie.export.invalid-${operation}-state`, `Movie ${operation} requires ${expected} state.`);
  }
  private reject(capability: string, boundary: string): MovieOperationResult<never> {
    return movieRejected("integrity-failure", capability, boundary);
  }
}
