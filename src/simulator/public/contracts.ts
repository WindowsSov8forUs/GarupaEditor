import type { GarupaChartJson } from "../../chart";
import type { StageCommandNote } from "../engine/data/stageCommand";
import type { ResolvedOriginalSkinRecipe } from "../engine/skin/contracts";
export type { StageCommandNote } from "../engine/data/stageCommand";

export type SimulatorPublicSessionMode = "live" | "rehearsal";
export type SimulatorPublicInputMode = "manual" | "auto";

export interface SimulatorChartDataPackage {
  readonly chart: GarupaChartJson;
  readonly bgm: Uint8Array;
  readonly isFullLength: boolean;
}

export type SimulatorPresentationPng = Uint8Array;

/**
 * A movie the host's resource store holds, handed over without its bytes passing through script memory. The
 * store vouches for what the simulator would otherwise derive from bytes: the digest it recorded when it wrote
 * the file, and the container it found the file to be (null: neither MP4 nor WebM).
 */
export interface SimulatorPresentationMvStoredFile {
  readonly blob: Blob;
  readonly sha256: string;
  readonly container: "mp4" | "webm" | null;
}

/** The movie as bytes the simulator inspects and digests itself, or as a file of the host's resource store. */
export type SimulatorPresentationMvPackage = ({ readonly bytes: Uint8Array } | { readonly stored: SimulatorPresentationMvStoredFile }) & {
  readonly musicStartDelayMilliseconds: number;
  /** Leading file time the original movie does not have; Play starts the file there. */
  readonly resourceLeadInMilliseconds: number;
};

export interface SimulatorPresentationPackage {
  readonly song: {
    readonly title: string;
    readonly bandName: string;
    readonly lyricist: string | null;
    readonly composer: string | null;
    readonly arranger: string | null;
  };
  readonly difficulty: {
    readonly type: "EASY" | "NORMAL" | "HARD" | "EXPERT" | "SPECIAL";
    readonly level: number;
  };
  readonly jacketPng: SimulatorPresentationPng;
  /** User-selected Home illustration, also shown beside judgment results. */
  readonly displayImagePng?: SimulatorPresentationPng | null;
  readonly stage: {
    readonly backdropPng: SimulatorPresentationPng;
    /**
     * The chart's custom background, shown as the original Light mode
     * (InGameGraphicsMode.Light) card illustration in place of the stage.
     */
    readonly illustBackgroundPng?: SimulatorPresentationPng | null;
    /** Optional independent presentation score; not inferred from playable notes. */
    readonly commandNotes?: readonly StageCommandNote[];
  };
  readonly mv: SimulatorPresentationMvPackage | null;
}

export type SimulatorSpecialSkinState = "on" | "off";

export interface SimulatorSpecialSkinComponentStates {
  readonly laneAndLine: SimulatorSpecialSkinState;
  readonly tapEffect: SimulatorSpecialSkinState;
  readonly rhythmIcon: SimulatorSpecialSkinState;
  readonly background: SimulatorSpecialSkinState;
  readonly soundEffect: SimulatorSpecialSkinState;
  readonly judge: SimulatorSpecialSkinState;
  readonly directionalFlickIcon: SimulatorSpecialSkinState;
}

export type SimulatorSpecialSkinSelection =
  | { readonly kind: "none" }
  | {
      readonly kind: "collabo";
      readonly seasonSpecialId: number;
      readonly components: SimulatorSpecialSkinComponentStates;
    }
  | {
      readonly kind: "limited";
      readonly limitedSkinId: number;
      readonly components: SimulatorSpecialSkinComponentStates;
    };

export interface SimulatorOriginalSkinSettings {
  readonly noteSkin: number;
  readonly fieldSkin: number;
  readonly tapEffect: number;
  readonly judgeSE: number;
  readonly directionalFlick: number;
  readonly directionalFlickEffect: number;
  readonly isFixedBG: boolean;
  readonly special: SimulatorSpecialSkinSelection;
}

export interface SimulatorOriginalLiveSettings {
  readonly judgementAdjustValue: number;
  readonly judgementAdjustValueB: number;
  readonly hideFastSlow: boolean;
  readonly lightGraphicsMode: boolean;
  readonly hideCombo: boolean;
  readonly displayComboPosition: number;
  readonly syncLine: boolean;
  readonly noteColor: boolean;
  readonly visibleTapLaneEffect: boolean;
  readonly allPerfectStatusDisplayMode: boolean;
  readonly mvDarkness: number;
  readonly longNoteLineBrightness: number;
  /** The custom background's brightness (percent), as the Light mode card background. */
  readonly lightModeBrightness: number;
  readonly suddenRate: number;
  readonly suddenLane: boolean;
}

export interface SimulatorLaunchConfig extends SimulatorOriginalLiveSettings {
  readonly sessionMode: SimulatorPublicSessionMode;
  readonly inputMode: SimulatorPublicInputMode;
  readonly highFrequencyMode: boolean;
  /** Resolved by the main program from the player's Skin settings, the mode, the chart and the MV route. */
  readonly skin: ResolvedOriginalSkinRecipe;
  readonly visual: {
    readonly specificSpeed: number;
    readonly noteSize: number;
  };
  readonly audio: {
    readonly masterGain: number;
    readonly bgmGain: number;
    readonly seGain: number;
  };
}

export interface SimulatorModuleLaunchRequest {
  readonly chartData: SimulatorChartDataPackage;
  readonly presentation: SimulatorPresentationPackage;
  readonly config: SimulatorLaunchConfig;
}

export type SimulatorModuleCloseReason =
  | "completed"
  | "play-again"
  | "game-over"
  | "user-closed"
  | "terminal-fault";

export interface SimulatorModuleFinalResult {
  readonly adjustedMusicPosition: number;
  readonly score: number;
  readonly life: number;
  readonly combo: number;
  readonly maxCombo: number;
  /** Miss, Bad, Good, Great, Perfect, in the committed InGameRecord order. */
  readonly judgementCounts: readonly [number, number, number, number, number];
  readonly fastCount: number;
  readonly slowCount: number;
  readonly clearStatus: 1 | 2 | 3;
}

/** The failure capability of a session ended because the platform took its graphics context away. */
export const SIMULATOR_GRAPHICS_CONTEXT_LOST_CAPABILITY = "simulator.runtime.graphics-context-lost";

export interface SimulatorModuleCleanupFailure {
  readonly capability: string;
  readonly boundary: string;
}

export interface SimulatorModuleFailure {
  readonly code:
    | "integrity-failure"
    | "resource-unavailable"
    | "resource-integrity"
    | "resource-decode"
    | "platform-unavailable"
    | "launch-failed";
  readonly capability: string;
  readonly boundary: string;
  readonly cleanupFailures?: readonly SimulatorModuleCleanupFailure[];
}

export interface SimulatorModuleCloseReport {
  readonly reason: SimulatorModuleCloseReason;
  readonly result: SimulatorModuleFinalResult | null;
  readonly failure: SimulatorModuleFailure | null;
}

export type SimulatorModuleLaunchResult =
  | {
      readonly status: "accepted";
      readonly closed: Promise<SimulatorModuleCloseReport>;
    }
  | {
      readonly status: "rejected";
      readonly failure: SimulatorModuleFailure;
    };

export type LaunchSimulatorModule = (
  request: SimulatorModuleLaunchRequest,
) => Promise<SimulatorModuleLaunchResult>;
