import { SIMULATOR_WORDING as w } from "./presentationLocalization";
import { CURRENT_PAUSE_SERIALIZED_GRAPHS } from "../backends/resources/currentPauseSerializedProfile";
import { ManualTouchPhase, type ManualInputFrame, type ManualInputTouch } from "../engine/data/manualInput";
import { integrityFailure, ok, type SimulatorResult } from "../engine/result";
import type { SimulatorTimelineControlState } from "../host/portableReplaySession";
import type { SimulatorSurfaceState } from "../platform/surfaceContracts";
import type { OriginalSurfaceLayout } from "./originalSurfaceLayout";
import { containsSerializedButton, isSerializedTouchRelease, SerializedButtonInput } from "../../components/SerializedButtonInput";
import {
  createRehearsalControlSceneLayout,
  resolveRehearsalControlTouch,
  type RehearsalControlCommand,
  type RehearsalControlSceneLayout,
} from "./rehearsalControlScene";

export type PauseControlState =
  | "playing"
  | "pause-menu"
  | "retry-confirm"
  | "abort-confirm"
  | "resume-countdown";

export type PauseControlCommandKind = "pause" | "resume" | "retry" | "abort" | "ui-decide" | "move-time-resume";
export interface PauseControlCommand {
  readonly kind: PauseControlCommandKind;
  readonly capability: object;
}

export interface PauseControlBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PauseControlLayout {
  readonly surfaceRevision: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly controlScale: number;
  readonly pause: {
    readonly centerBottomLeft: readonly [number, number];
    readonly visibleBoundsTopLeft: PauseControlBounds;
    readonly hitCircleRadiusPixels: number;
  };
  readonly pauseMenu: {
    readonly windowBoundsTopLeft: PauseControlBounds;
    readonly abortBoundsTopLeft: PauseControlBounds;
    readonly retryBoundsTopLeft: PauseControlBounds;
    readonly resumeBoundsTopLeft: PauseControlBounds;
  };
  readonly retryConfirmation: {
    readonly windowBoundsTopLeft: PauseControlBounds;
    readonly cancelBoundsTopLeft: PauseControlBounds;
    readonly confirmBoundsTopLeft: PauseControlBounds;
  };
  readonly abortConfirmation: {
    readonly windowBoundsTopLeft: PauseControlBounds;
    readonly cancelBoundsTopLeft: PauseControlBounds;
    readonly confirmBoundsTopLeft: PauseControlBounds;
  };
  readonly rehearsal: RehearsalControlSceneLayout;
}

export interface PauseControlSceneSnapshot {
  readonly presentationSeconds: number;
  readonly state: PauseControlState;
  readonly surfaceRevision: number;
  readonly mode: SimulatorTimelineControlState["mode"];
  readonly playable: boolean;
  readonly hudAlpha?: number;
  readonly terminalPresentationActive: boolean;
  readonly layout: PauseControlLayout;
  readonly resumeCountdownSecondsRemaining: number | null;
  readonly resumeCountdownElapsedSeconds: number | null;
  /** ResumeCountDownOneSecAnimation after a MoveTime, until its Animator stops at 1.9 s. */
  readonly moveTimeCountdown: Readonly<{ elapsedSeconds: number; returned: boolean }> | null;
  readonly pressedButtons: readonly string[];
  readonly words: typeof VISIBLE_WORDS;
}

export interface PauseControlRouteResult {
  readonly manualFrame: ManualInputFrame | null;
  readonly commands: readonly (PauseControlCommand | RehearsalControlCommand)[];
  readonly snapshot: PauseControlSceneSnapshot;
}

const RESUME_COUNTDOWN_SECONDS = Math.fround(3);
// ResumeCountDownOneSecAnimamtion events: onFinishRhythmGameStartCountDownAnimation resumes,
// onFinishRhythmGameStartCountDownAnimationPerfectly disables the Animator.
const MOVE_TIME_RESUME_EVENT_SECONDS = Math.fround(1.399999976158142);
const MOVE_TIME_COUNTDOWN_END_SECONDS = Math.fround(1.899999976158142);
const PAUSE_LOCAL_X = Math.fround(-42);
const PAUSE_LOCAL_Y = Math.fround(-54);
const PAUSE_WIDTH = Math.fround(68);
const PAUSE_HEIGHT = Math.fround(70);
const PAUSE_RADIUS_WORLD = Math.fround(0.15000000596046448);
const RETRYABLE_WINDOW_WIDTH = Math.fround(922);
const RETRYABLE_WINDOW_HEIGHT = Math.fround(320);
const RETRYABLE_BUTTON_WIDTH = Math.fround(248);
const RETRYABLE_BUTTON_HEIGHT = Math.fround(72);
const RETRYABLE_BUTTON_Y = Math.fround(-94.00001525878906);
const ABORT_BUTTON_X = Math.fround(-274);
const RETRY_BUTTON_X = Math.fround(0);
const RESUME_BUTTON_X = Math.fround(272.0000305175781);
const RETRY_CONFIRM_WINDOW_WIDTH = Math.fround(CURRENT_PAUSE_SERIALIZED_GRAPHS.selectable.window.size[0]);
const RETRY_CONFIRM_WINDOW_HEIGHT = Math.fround(CURRENT_PAUSE_SERIALIZED_GRAPHS.selectable.window.size[1]);
const ABORT_CONFIRM_WINDOW_WIDTH = Math.fround(CURRENT_PAUSE_SERIALIZED_GRAPHS.annotated.window.size[0]);
const ABORT_CONFIRM_WINDOW_HEIGHT = Math.fround(CURRENT_PAUSE_SERIALIZED_GRAPHS.annotated.window.size[1]);
const RETRY_CONFIRM_BUTTON_Y = Math.fround(-CURRENT_PAUSE_SERIALIZED_GRAPHS.selectable.buttons[0]!.position[1]);
const ABORT_CONFIRM_BUTTON_Y = Math.fround(-CURRENT_PAUSE_SERIALIZED_GRAPHS.annotated.buttons[0]!.position[1]);
const CANCEL_BUTTON_X = Math.fround(-136.00001525878906);
const RETRY_CONFIRM_BUTTON_X = Math.fround(136);
const ABORT_CONFIRM_BUTTON_X = Math.fround(135);

const VISIBLE_WORDS = deepFreeze({
  pause: { title: w.dialog_rhythmgamePause_title, message: w.dialog_rhythmgamePause_retryableBody,
    buttons: [w.dialog_rhythmgamePause_retire, w.dialog_rhythmgameRetry_buttonRetry, w.dialog_rhythmgamePause_resume] as const },
  retry: { title: w.dialog_rhythmgameRetry_title, message: w.dialog_rhythmgameRetry_body,
    buttons: [w.dialog_button_cancel, w.dialog_rhythmgameRetry_buttonRetry] as const },
  abort: { title: w.dialog_rhythmgameRetire_title, message: w.dialog_rhythmgameRetire_body,
    annotation: w.dialog_rhythmgameRetire_annotatedLB, buttons: [w.dialog_button_cancel, w.dialog_rhythmgamePause_retire] as const },
});

type PressTarget = "abort" | "retry" | "resume" | "cancel" | "confirm";

interface IssuedPauseCommand {
  readonly kind: PauseControlCommandKind;
  readonly mode: SimulatorTimelineControlState["mode"];
  readonly surfaceRevision: number;
  consumed: boolean;
}

const issuedCommands = new WeakMap<object, IssuedPauseCommand>();

export class PauseControlSceneOwner {
  private state: PauseControlState = "playing";
  private countdown = Math.fround(0);
  private countdownStartedAt: number | null = null;
  private moveTimeCountdown: { count: number; startedAt: number; returned: boolean; resumed: boolean } | null = null;
  private presentationSeconds = 0;
  private readonly buttons = new SerializedButtonInput<PressTarget>();
  private disposed = false;

  route(
    deltaTimeSeconds: number,
    manualFrame: ManualInputFrame | null,
    controlState: SimulatorTimelineControlState,
    layout: PauseControlLayout,
    hardwareBack = false,
  ): SimulatorResult<PauseControlRouteResult> {
    if (this.disposed || !validControlState(controlState) || !validLayout(layout) ||
      !Number.isFinite(deltaTimeSeconds) || Math.fround(deltaTimeSeconds) < 0 ||
      typeof hardwareBack !== "boolean" ||
      (manualFrame !== null && (typeof manualFrame !== "object" || !Array.isArray(manualFrame.touches)))) {
      return integrityFailure(
        "pause.control.invalid-route-state",
        "The Pause owner consumes one live owner, exact four-mode state, initial-surface layout, finite non-negative Float32 frame and explicit raw touch array.",
      );
    }
    this.presentationSeconds += deltaTimeSeconds;
    const commands: Array<PauseControlCommand | RehearsalControlCommand> = [];
    const touches = manualFrame?.touches ?? [];
    const gameplay: ManualInputTouch[] = [];

    // PlayOneSecCountdownAnimation starts on the coroutine step after the MoveTime; a MoveTime
    // pressed during the countdown replays the clip from its start.
    if (controlState.moveTimeWaiting && this.moveTimeCountdown?.count !== controlState.moveTimeCount) {
      this.moveTimeCountdown = { count: controlState.moveTimeCount, startedAt: this.presentationSeconds,
        returned: controlState.moveTimeReturned, resumed: false };
    }
    if (this.moveTimeCountdown !== null) {
      const elapsed = this.presentationSeconds - this.moveTimeCountdown.startedAt;
      if (!this.moveTimeCountdown.resumed && controlState.moveTimeWaiting && elapsed >= MOVE_TIME_RESUME_EVENT_SECONDS) {
        commands.push(issue("move-time-resume", controlState.mode, layout.surfaceRevision));
        this.moveTimeCountdown.resumed = true;
      }
      if (elapsed >= MOVE_TIME_COUNTDOWN_END_SECONDS) this.moveTimeCountdown = null;
    }
    const moveTimeHeld = controlState.moveTimeWaiting || controlState.moveTimeInProgress;

    if (hardwareBack && !moveTimeHeld) {
      if (this.state === "playing" && controlState.playable && !controlState.paused && !controlState.moveTimeInProgress) {
        commands.push(issue("pause", controlState.mode, layout.surfaceRevision));
        this.state = "pause-menu";
        this.buttons.clear();
      } else if (this.state === "pause-menu" && controlState.playable && controlState.paused && !controlState.moveTimeInProgress) {
        commands.push(issue("ui-decide", controlState.mode, layout.surfaceRevision));
        this.state = "resume-countdown";
        this.countdown = RESUME_COUNTDOWN_SECONDS;
        this.countdownStartedAt = this.presentationSeconds;
        this.buttons.clear();
      } else if (this.state === "retry-confirm" || this.state === "abort-confirm") {
        this.state = "pause-menu";
        this.buttons.clear();
      }
    }

    if (this.state === "resume-countdown") {
      if (!controlState.paused) return this.reject("pause.control.countdown-engine-not-paused", "Resume countdown requires the engine to remain paused until its exact three-second callback.");
      this.countdown = Math.fround(RESUME_COUNTDOWN_SECONDS - (this.presentationSeconds - this.countdownStartedAt!));
      if (this.countdown <= 0) {
        this.countdown = Math.fround(0);
        commands.push(issue("resume", controlState.mode, layout.surfaceRevision));
        this.state = "playing";
      }
    }

    // One MoveTime a frame: the first changes the timeline, so a second issued against this frame's state could
    // not be consumed. Two presses share a frame when a frame outlasts the time between them.
    let moveTimeIssued = false;
    for (const touch of touches) {
      if (!validTouch(touch)) return this.reject("pause.control.invalid-touch", "Pause routing rejects malformed raw touches without forwarding a repaired gameplay frame.");
      if (this.state !== "playing") {
        const routed = this.routeModalTouch(touch, controlState, layout, commands);
        if (routed.status !== "ok") return routed;
        continue;
      }
      if (!controlState.playable || controlState.paused || controlState.moveTimeInProgress) {
        continue;
      }
      // In MoveTimeWaitForPlay ExecInput only checks the MoveTime buttons.
      if (!controlState.moveTimeWaiting && touch.phase === ManualTouchPhase.Began && insideCircle(touch.position, layout.pause)) {
        commands.push(issue("pause", controlState.mode, layout.surfaceRevision));
        this.state = "pause-menu";
        this.buttons.clear();
        continue;
      }
      const rehearsal = resolveRehearsalControlTouch(
        controlState.mode,
        phaseName(touch.phase),
        touch.position,
        controlState,
        layout.rehearsal,
      );
      if (rehearsal.status !== "ok") return rehearsal;
      if (rehearsal.value !== null) {
        if (!moveTimeIssued) commands.push(rehearsal.value);
        moveTimeIssued = true;
        continue;
      }
      if (controlState.mode.inputMode === "manual" && !controlState.moveTimeWaiting) gameplay.push(touch);
    }

    const filtered = manualFrame === null
      ? null
      : Object.freeze({ touches: Object.freeze(gameplay) });
    const result = Object.freeze({
      manualFrame: filtered,
      commands: Object.freeze(commands),
      snapshot: this.snapshot(
        controlState.mode,
        layout,
        controlState.playable,
        controlState.terminalPresentationActive === true,
        controlState.hudAlpha,
      ),
    });
    return ok(result);
  }

  snapshot(
    mode: SimulatorTimelineControlState["mode"],
    layout: PauseControlLayout,
    playable = true,
    terminalPresentationActive = false,
    hudAlpha = playable ? Math.fround(1) : Math.fround(0),
  ): PauseControlSceneSnapshot {
    return deepFreeze({
      state: this.state,
      presentationSeconds: this.presentationSeconds,
      surfaceRevision: layout.surfaceRevision,
      mode,
      playable,
      hudAlpha: Math.fround(hudAlpha),
      terminalPresentationActive,
      layout,
      resumeCountdownSecondsRemaining: this.state === "resume-countdown" ? this.countdown : null,
      resumeCountdownElapsedSeconds: this.countdownStartedAt === null ? null : this.presentationSeconds - this.countdownStartedAt,
      moveTimeCountdown: this.moveTimeCountdown === null ? null : {
        elapsedSeconds: this.presentationSeconds - this.moveTimeCountdown.startedAt,
        returned: this.moveTimeCountdown.returned,
      },
      pressedButtons: Object.freeze(this.buttons.pressedTargets),
      words: VISIBLE_WORDS,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buttons.clear();
    this.countdown = Math.fround(0);
  }

  private routeModalTouch(
    touch: ManualInputTouch,
    controlState: SimulatorTimelineControlState,
    layout: PauseControlLayout,
    commands: Array<PauseControlCommand | RehearsalControlCommand>,
  ): SimulatorResult<void> {
    if (this.state === "resume-countdown") return ok(undefined);
    const target = this.targetAt(touch.position, layout, controlState.mode);
    if (touch.phase === ManualTouchPhase.Began) {
      this.buttons.press(touch.fingerId, target);
      return ok(undefined);
    }
    if (!isSerializedTouchRelease(touch.phase)) return ok(undefined);
    const pressed = this.buttons.release(touch.fingerId, target);
    if (pressed === null) return ok(undefined);
    commands.push(issue("ui-decide", controlState.mode, layout.surfaceRevision));
    if (this.state === "pause-menu") {
      if (pressed === "resume") {
        this.state = "resume-countdown";
        this.countdown = RESUME_COUNTDOWN_SECONDS;
        this.countdownStartedAt = this.presentationSeconds;
        this.buttons.clear();
      } else if (pressed === "retry") {
        this.state = "retry-confirm";
        this.buttons.clear();
      } else if (pressed === "abort") {
        this.state = "abort-confirm";
        this.buttons.clear();
      }
      return ok(undefined);
    }
    if (pressed === "cancel") {
      this.state = "pause-menu";
      this.buttons.clear();
      return ok(undefined);
    }
    if (pressed === "confirm") {
      commands.push(issue(this.state === "retry-confirm" ? "retry" : "abort", controlState.mode, layout.surfaceRevision));
      this.state = "playing";
      this.buttons.clear();
    }
    return ok(undefined);
  }

  private targetAt(position: Readonly<{ x: number; y: number }>, layout: PauseControlLayout,
    mode: SimulatorTimelineControlState["mode"]): PressTarget | null {
    const topLeft = { x: position.x, y: Math.fround(layout.viewportHeight - position.y) };
    if (this.state === "pause-menu") {
      if (containsSerializedButton(topLeft, layout.pauseMenu.abortBoundsTopLeft)) return "abort";
      if (containsSerializedButton(topLeft, layout.pauseMenu.retryBoundsTopLeft)) return "retry";
      if (containsSerializedButton(topLeft, layout.pauseMenu.resumeBoundsTopLeft)) return "resume";
      return null;
    }
    if (this.state === "retry-confirm" || this.state === "abort-confirm") {
      // Practice retires through the plain SelectableCommonDialog (RhythmGameRetireAnnotatedDialog is
      // chosen only when isEnablePractice is false), the same template as the Retry confirmation.
      const confirmation = this.state === "retry-confirm" || mode.sessionMode === "rehearsal"
        ? layout.retryConfirmation : layout.abortConfirmation;
      if (containsSerializedButton(topLeft, confirmation.cancelBoundsTopLeft)) return "cancel";
      if (containsSerializedButton(topLeft, confirmation.confirmBoundsTopLeft)) return "confirm";
    }
    return null;
  }

  private reject<T>(capability: string, boundary: string): SimulatorResult<T> {
    return integrityFailure(capability, boundary);
  }
}

export function createPauseControlLayout(layout: OriginalSurfaceLayout): SimulatorResult<PauseControlLayout> {
  if (layout === null || typeof layout !== "object" || layout.surface?.origin !== "bottom-left" ||
    !Number.isFinite(layout.ui.screenToSafeChildScale) || layout.ui.screenToSafeChildScale <= 0) {
    return integrityFailure(
      "pause.control.invalid-surface-layout",
      "Pause layout requires the exact initial-landscape StarUI/FitWidth/ScreenToSafeArea owner and never derives geometry from a screenshot.",
    );
  }
  const scale = layout.ui.screenToSafeChildScale;
  const width = layout.surface.viewportWidth;
  const height = layout.surface.viewportHeight;
  const safe = layout.starUi.safeArea;
  const safeRight = add(safe.x, safe.width);
  const safeTop = add(safe.y, safe.height);
  const centerBottomLeft = Object.freeze([
    add(safeRight, mul(PAUSE_LOCAL_X, scale)),
    add(safeTop, mul(PAUSE_LOCAL_Y, scale)),
  ] as const);
  const pauseWidth = mul(PAUSE_WIDTH, scale);
  const pauseHeight = mul(PAUSE_HEIGHT, scale);
  const centered = (localX: number, localY: number, widgetWidth: number, widgetHeight: number): PauseControlBounds => {
    const centerX = add(Math.fround(width / 2), mul(localX, scale));
    const centerTopY = sub(Math.fround(height / 2), mul(localY, scale));
    return bounds(sub(centerX, div(mul(widgetWidth, scale), 2)), sub(centerTopY, div(mul(widgetHeight, scale), 2)), mul(widgetWidth, scale), mul(widgetHeight, scale));
  };
  const pauseWindowWidth = mul(RETRYABLE_WINDOW_WIDTH, scale);
  const pauseWindowHeight = mul(RETRYABLE_WINDOW_HEIGHT, scale);
  const retryConfirmWindowWidth = mul(RETRY_CONFIRM_WINDOW_WIDTH, scale);
  const retryConfirmWindowHeight = mul(RETRY_CONFIRM_WINDOW_HEIGHT, scale);
  const abortConfirmWindowWidth = mul(ABORT_CONFIRM_WINDOW_WIDTH, scale);
  const abortConfirmWindowHeight = mul(ABORT_CONFIRM_WINDOW_HEIGHT, scale);
  return ok(deepFreeze({
    surfaceRevision: layout.surface.revision,
    viewportWidth: width,
    viewportHeight: height,
    controlScale: scale,
    pause: {
      centerBottomLeft,
      visibleBoundsTopLeft: bounds(
        sub(centerBottomLeft[0], div(pauseWidth, 2)),
        sub(height, add(centerBottomLeft[1], div(pauseHeight, 2))),
        pauseWidth,
        pauseHeight,
      ),
      hitCircleRadiusPixels: mul(PAUSE_RADIUS_WORLD, layout.camera.pixelsPerWorldUnit),
    },
    pauseMenu: {
      windowBoundsTopLeft: bounds(sub(width / 2, pauseWindowWidth / 2), sub(height / 2, pauseWindowHeight / 2), pauseWindowWidth, pauseWindowHeight),
      abortBoundsTopLeft: centered(ABORT_BUTTON_X, RETRYABLE_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
      retryBoundsTopLeft: centered(RETRY_BUTTON_X, RETRYABLE_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
      resumeBoundsTopLeft: centered(RESUME_BUTTON_X, RETRYABLE_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
    },
    retryConfirmation: {
      windowBoundsTopLeft: bounds(sub(width / 2, retryConfirmWindowWidth / 2), sub(height / 2, retryConfirmWindowHeight / 2), retryConfirmWindowWidth, retryConfirmWindowHeight),
      cancelBoundsTopLeft: centered(CANCEL_BUTTON_X, RETRY_CONFIRM_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
      confirmBoundsTopLeft: centered(RETRY_CONFIRM_BUTTON_X, RETRY_CONFIRM_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
    },
    abortConfirmation: {
      windowBoundsTopLeft: bounds(sub(width / 2, abortConfirmWindowWidth / 2), sub(height / 2, abortConfirmWindowHeight / 2), abortConfirmWindowWidth, abortConfirmWindowHeight),
      cancelBoundsTopLeft: centered(CANCEL_BUTTON_X, ABORT_CONFIRM_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
      confirmBoundsTopLeft: centered(ABORT_CONFIRM_BUTTON_X, ABORT_CONFIRM_BUTTON_Y, RETRYABLE_BUTTON_WIDTH, RETRYABLE_BUTTON_HEIGHT),
    },
    rehearsal: createRehearsalControlSceneLayout(layout),
  }));
}

export function consumePauseControlCommand(
  command: PauseControlCommand,
  state: SimulatorTimelineControlState,
  surface: SimulatorSurfaceState,
): SimulatorResult<PauseControlCommandKind> {
  if (command === null || typeof command !== "object" ||
    !["pause", "resume", "retry", "abort", "ui-decide", "move-time-resume"].includes(command.kind) ||
    command.capability === null || typeof command.capability !== "object") {
    return integrityFailure("pause.control.invalid-command", "Only opaque one-use Pause scene commands are accepted.");
  }
  const issued = issuedCommands.get(command.capability);
  const moveTimeResume = command.kind === "move-time-resume";
  const expectedPaused = command.kind !== "pause" && !moveTimeResume;
  if (issued === undefined || issued.consumed || issued.kind !== command.kind || issued.mode !== state.mode ||
    issued.surfaceRevision !== surface.revision || !state.playable || state.paused !== expectedPaused || state.moveTimeInProgress ||
    state.moveTimeWaiting !== moveTimeResume) {
    return integrityFailure(
      "pause.control.foreign-stale-or-state-mismatched-command",
      "Pause command identity, canonical mode, initial surface, playable state and paused transition must still match at consumption.",
    );
  }
  issued.consumed = true;
  return ok(command.kind);
}

function issue(kind: PauseControlCommandKind, mode: SimulatorTimelineControlState["mode"], surfaceRevision: number): PauseControlCommand {
  const capability = Object.freeze({});
  issuedCommands.set(capability, { kind, mode, surfaceRevision, consumed: false });
  return Object.freeze({ kind, capability });
}

function phaseName(phase: ManualInputTouch["phase"]): "began" | "moved" | "ended" {
  return phase === ManualTouchPhase.Began ? "began" : isSerializedTouchRelease(phase) ? "ended" : "moved";
}

function validControlState(value: unknown): value is SimulatorTimelineControlState {
  if (value === null || typeof value !== "object") return false;
  const state = value as SimulatorTimelineControlState;
  return typeof state.playable === "boolean" && typeof state.paused === "boolean" && typeof state.moveTimeInProgress === "boolean" &&
    typeof state.moveTimeWaiting === "boolean" && Number.isSafeInteger(state.moveTimeCount) && typeof state.moveTimeReturned === "boolean" &&
    Number.isFinite(state.timelineSeconds) && state.timelineSeconds >= 0 &&
    (state.hudAlpha === undefined || Number.isFinite(state.hudAlpha) && state.hudAlpha >= 0 && state.hudAlpha <= 1 && Math.fround(state.hudAlpha) === state.hudAlpha) &&
    (state.terminalPresentationActive === undefined || typeof state.terminalPresentationActive === "boolean");
}
function validLayout(value: unknown): value is PauseControlLayout {
  if (value === null || typeof value !== "object") return false;
  const layout = value as PauseControlLayout;
  return Number.isSafeInteger(layout.surfaceRevision) && layout.surfaceRevision >= 0 &&
    Number.isSafeInteger(layout.viewportWidth) && layout.viewportWidth > 0 && Number.isSafeInteger(layout.viewportHeight) && layout.viewportHeight > 0 &&
    Number.isFinite(layout.pause?.hitCircleRadiusPixels) && layout.pause.hitCircleRadiusPixels > 0;
}
function validTouch(value: unknown): value is ManualInputTouch {
  if (value === null || typeof value !== "object") return false;
  const touch = value as ManualInputTouch;
  return Number.isSafeInteger(touch.fingerId) && touch.fingerId >= 0 && touch.fingerId <= 14 &&
    Object.values(ManualTouchPhase).includes(touch.phase) &&
    Number.isFinite(touch.position?.x) && Number.isFinite(touch.position?.y);
}
function insideCircle(point: Readonly<{ x: number; y: number }>, control: PauseControlLayout["pause"]): boolean {
  const dx = Math.fround(point.x - control.centerBottomLeft[0]);
  const dy = Math.fround(point.y - control.centerBottomLeft[1]);
  return Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy)) <= Math.fround(control.hitCircleRadiusPixels * control.hitCircleRadiusPixels);
}
function bounds(x: number, y: number, width: number, height: number): PauseControlBounds {
  return Object.freeze({ x: Math.fround(x), y: Math.fround(y), width: Math.fround(width), height: Math.fround(height) });
}
function add(a: number, b: number): number { return Math.fround(Math.fround(a) + Math.fround(b)); }
function sub(a: number, b: number): number { return Math.fround(Math.fround(a) - Math.fround(b)); }
function mul(a: number, b: number): number { return Math.fround(Math.fround(a) * Math.fround(b)); }
function div(a: number, b: number): number { return Math.fround(Math.fround(a) / Math.fround(b)); }
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}
