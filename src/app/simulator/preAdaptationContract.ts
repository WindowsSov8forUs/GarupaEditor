import { createOriginalLiveSettings, createSimulatorModeIdentity, resolveOriginalSkinRecipe } from "../../simulator/public/settings";
import type { SimulatorLaunchConfig, SimulatorOriginalSkinSettings } from "../../simulator/public/contracts";
import { UserFacingError } from "../../services/userFacingError";

export const SIMULATOR_PRE_ADAPTATION_DEFAULTS = Object.freeze({
  sessionMode: "live" as const,
  inputMode: "auto" as const,
  judgementAdjustValue: 0,
  judgementAdjustValueB: 0,
  noteColor: true,
  visibleTapLaneEffect: true,
  allPerfectStatusDisplayMode: true,
  mvDarkness: 20,
  lightModeBrightness: 80,
  masterGain: Math.fround(1),
  skin: Object.freeze({
    noteSkin: 0,
    fieldSkin: 0,
    tapEffect: 0,
    judgeSE: 0,
    directionalFlick: 0,
    directionalFlickEffect: 0,
    isFixedBG: false,
    special: Object.freeze({ kind: "none" as const }),
  }),
});

export type SimulatorModeSelection = Pick<SimulatorLaunchConfig, "sessionMode" | "inputMode">;

export interface SimulatorPreAdaptationInput extends SimulatorModeSelection {
  readonly judgementAdjustValue: number;
  readonly judgementAdjustValueB: number;
  readonly noteColor: boolean;
  readonly visibleTapLaneEffect: boolean;
  readonly mvDarkness: number;
  readonly longNoteLineBrightness: number;
  readonly lightModeBrightness: number;
  readonly suddenRate: number;
  readonly suddenLane: boolean;
  readonly skin: SimulatorOriginalSkinSettings;
  readonly masterGainPercent: number;

  readonly fps: 60 | 120;
  readonly noteSize: number;
  readonly noteSpeed: number;
  readonly hideFastSlow: boolean;
  readonly lightGraphicsMode: boolean;
  readonly hideCombo: boolean;
  readonly displayComboPosition: number;
  readonly syncLine: boolean;
  readonly allPerfectStatusDisplayMode: boolean;
  readonly bgmGainPercent: number;
  readonly seGainPercent: number;
}

/** What the Skin recipe depends on besides the settings and the mode: the chart's route and the background route. */
export interface SimulatorSkinRoute {
  readonly chartMode: "ordinary" | "habahiro";
  readonly backgroundMode: "standard" | "mv";
}

export function buildSimulatorPreAdaptedConfig(
  input: SimulatorPreAdaptationInput,
  route: SimulatorSkinRoute,
): SimulatorLaunchConfig {
  const live = createOriginalLiveSettings({ ...input, highFrequencyMode: input.fps === 120 });
  if (live.status !== "ok") throw new UserFacingError("游玩设置参数超出有效范围，请检查设置后重试。");
  // The resolver validates the settings against the original domains before resolving them.
  const skin = resolveOriginalSkinRecipe(input.skin, createSimulatorModeIdentity(input.sessionMode, input.inputMode),
    route.chartMode, route.backgroundMode);
  if (skin.status !== "ok") throw new Error(`${skin.capability}: ${skin.boundary}`);
  const masterGain = exactUnitPercent(input.masterGainPercent, "主音量");
  const noteSize = exactFloat32(input.noteSize, "note size");
  const specificSpeed = exactFloat32(input.noteSpeed, "note speed");
  if (noteSize < 10 || noteSize > 200) throw new UserFacingError("音符大小设置超出有效范围（10～200）。");
  if (!(specificSpeed > 0)) throw new UserFacingError("音符流速必须大于 0。");
  const bgmGain = exactUnitPercent(input.bgmGainPercent, "音乐音量");
  const seGain = exactUnitPercent(input.seGainPercent, "音效音量");
  if (input.fps !== 60 && input.fps !== 120) throw new Error("Simulator FPS must be exactly 60 or 120.");
  if (typeof input.syncLine !== "boolean") throw new Error("Simulator SyncLine requires one explicit boolean.");
  if (typeof input.allPerfectStatusDisplayMode !== "boolean") {
    throw new Error("Simulator コンボ状態表示 requires one resolved boolean.");
  }
  return Object.freeze({
    sessionMode: input.sessionMode,
    inputMode: input.inputMode,
    highFrequencyMode: input.fps === 120,
    judgementAdjustValue: input.judgementAdjustValue,
    judgementAdjustValueB: input.judgementAdjustValueB,
    hideFastSlow: input.hideFastSlow,
    lightGraphicsMode: input.lightGraphicsMode,
    hideCombo: input.hideCombo,
    displayComboPosition: input.displayComboPosition,
    syncLine: input.syncLine,
    noteColor: input.noteColor,
    visibleTapLaneEffect: input.visibleTapLaneEffect,
    allPerfectStatusDisplayMode: input.allPerfectStatusDisplayMode,
    mvDarkness: input.mvDarkness,
    longNoteLineBrightness: input.longNoteLineBrightness,
    lightModeBrightness: input.lightModeBrightness,
    suddenRate: input.suddenRate, suddenLane: input.suddenLane,
    skin: skin.value,
    visual: Object.freeze({
      specificSpeed,
      noteSize,
    }),
    audio: Object.freeze({
      masterGain,
      bgmGain,
      seGain,
    }),
  });
}

export function resolveSimulatorAllPerfectStatusDisplayMode(value: unknown): boolean {
  return typeof value === "boolean"
    ? value
    : SIMULATOR_PRE_ADAPTATION_DEFAULTS.allPerfectStatusDisplayMode;
}

function exactFloat32(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be finite.`);
  const rounded = Math.fround(value);
  if (!Number.isFinite(rounded)) throw new Error(`${label} cannot be represented as Float32.`);
  return rounded;
}

function exactUnitPercent(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new UserFacingError(`${label}设置超出有效范围（0～100）。`);
  }
  return Math.fround(value / 100);
}
