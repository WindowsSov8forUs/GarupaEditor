import type { ResourceSnapshotId } from "../../resources/contracts";
import type { SimulatorLaunchConfig, SimulatorModuleCloseReason, StageCommandNote } from "../../simulator/public/contracts";

export const SIMULATOR_WINDOW_READY_EVENT = "simulator:ready";
export const SIMULATOR_WINDOW_PAYLOAD_EVENT = "simulator:payload";
export const SIMULATOR_WINDOW_CLOSED_EVENT = "simulator:closed";

export const SIMULATOR_MEDIA_SLOTS = Object.freeze({
  bgm: "simulator.media.bgm",
  jacket: "simulator.media.jacket",
  stage: "simulator.media.stage",
  illustBackground: "simulator.media.illust-background",
  mv: "simulator.media.mv",
  displayImage: "simulator.media.display-image",
} as const);

export type SimulatorTransportFloat32Bits = `0x${string}`;

export type SimulatorLaunchTransportConfig = Omit<SimulatorLaunchConfig, "visual" | "audio"> & {
  readonly visual: {
    readonly specificSpeed: SimulatorTransportFloat32Bits;
    readonly noteSize: SimulatorTransportFloat32Bits;
  };
  readonly audio: {
    readonly masterGain: SimulatorTransportFloat32Bits;
    readonly bgmGain: SimulatorTransportFloat32Bits;
    readonly seGain: SimulatorTransportFloat32Bits;
  };
};

export interface SimulatorLaunchTransportDescriptor {
  readonly schemaVersion: 7;
  readonly requestId: string;
  /**
   * The launch snapshot: the media slots plus one `simulator.resource:<logical resource>` slot for every resource
   * the resolved Skin needs. The main program resolves, downloads and binds all of them before launch.
   */
  readonly snapshotId: ResourceSnapshotId;
  readonly chartJson: string;
  readonly isFullLength: boolean;
  readonly presentation: {
    readonly commandNotes?: readonly StageCommandNote[];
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
    readonly mvEnabled: boolean;
    readonly mvMusicStartDelayMilliseconds: number;
    /** File time before the original movie's first frame (Bestdori lead-in); 0 for other sources. */
    readonly mvResourceLeadInMilliseconds: number;
  };
  readonly config: SimulatorLaunchTransportConfig;
  readonly requestedWindow: {
    readonly width: number;
    readonly height: number;
  };
}

export interface SimulatorWindowReadyPayload {
  readonly requestId: string;
  readonly label: string;
}

export interface SimulatorWindowPayloadEnvelope {
  readonly requestId: string;
  readonly descriptor: SimulatorLaunchTransportDescriptor;
}

/** Where the opener goes when the live ends: leave the preparation, return to it for
 * もう1回ライブ, or stay on it after a launch that never ran. */
/** "blocked": the chart cannot be played as it stands; no window opened and the opener explained why. */
export type SimulatorWindowExit = "leave" | "play-again" | "failed" | "blocked";

export interface SimulatorWindowClosedPayload {
  readonly requestId: string;
  readonly status: "closed" | "rejected";
  /** "play-again" returns to the same live preparation; null for rejected launches. */
  readonly reason: SimulatorModuleCloseReason | null;
  readonly capability: string | null;
  readonly boundary: string | null;
}

export function encodeSimulatorLaunchTransportConfig(
  config: SimulatorLaunchConfig,
): SimulatorLaunchTransportConfig {
  return Object.freeze({
    sessionMode: config.sessionMode,
    inputMode: config.inputMode,
    highFrequencyMode: config.highFrequencyMode,
    judgementAdjustValue: config.judgementAdjustValue,
    judgementAdjustValueB: config.judgementAdjustValueB,
    hideFastSlow: config.hideFastSlow,
    lightGraphicsMode: config.lightGraphicsMode,
    hideCombo: config.hideCombo,
    displayComboPosition: config.displayComboPosition,
    syncLine: config.syncLine,
    noteColor: config.noteColor,
    visibleTapLaneEffect: config.visibleTapLaneEffect,
    allPerfectStatusDisplayMode: config.allPerfectStatusDisplayMode,
    mvDarkness: config.mvDarkness,
    longNoteLineBrightness: config.longNoteLineBrightness,
    lightModeBrightness: config.lightModeBrightness,
    suddenRate: config.suddenRate, suddenLane: config.suddenLane,
    skin: config.skin,
    visual: Object.freeze({
      specificSpeed: encodeFloat32(config.visual.specificSpeed, "specificSpeed"),
      noteSize: encodeFloat32(config.visual.noteSize, "noteSize"),
    }),
    audio: Object.freeze({
      masterGain: encodeFloat32(config.audio.masterGain, "masterGain"),
      bgmGain: encodeFloat32(config.audio.bgmGain, "bgmGain"),
      seGain: encodeFloat32(config.audio.seGain, "seGain"),
    }),
  });
}

export function decodeSimulatorLaunchTransportConfig(
  config: SimulatorLaunchTransportConfig,
): SimulatorLaunchConfig {
  if (
    config === null || typeof config !== "object" || Array.isArray(config) ||
    config.visual === null || typeof config.visual !== "object" || Array.isArray(config.visual) ||
    config.audio === null || typeof config.audio !== "object" || Array.isArray(config.audio)
  ) throw new Error("Simulator transport config requires the exact Schema 16 projection and six Float32 bit strings.");
  return Object.freeze({
    sessionMode: config.sessionMode,
    inputMode: config.inputMode,
    highFrequencyMode: config.highFrequencyMode,
    judgementAdjustValue: config.judgementAdjustValue,
    judgementAdjustValueB: config.judgementAdjustValueB,
    hideFastSlow: config.hideFastSlow,
    lightGraphicsMode: config.lightGraphicsMode,
    hideCombo: config.hideCombo,
    displayComboPosition: config.displayComboPosition,
    syncLine: config.syncLine,
    noteColor: config.noteColor,
    visibleTapLaneEffect: config.visibleTapLaneEffect,
    allPerfectStatusDisplayMode: config.allPerfectStatusDisplayMode,
    mvDarkness: config.mvDarkness,
    longNoteLineBrightness: config.longNoteLineBrightness,
    lightModeBrightness: config.lightModeBrightness,
    suddenRate: config.suddenRate, suddenLane: config.suddenLane,
    skin: config.skin,
    visual: Object.freeze({
      specificSpeed: decodeFloat32(config.visual.specificSpeed, "specificSpeed"),
      noteSize: decodeFloat32(config.visual.noteSize, "noteSize"),
    }),
    audio: Object.freeze({
      masterGain: decodeFloat32(config.audio.masterGain, "masterGain"),
      bgmGain: decodeFloat32(config.audio.bgmGain, "bgmGain"),
      seGain: decodeFloat32(config.audio.seGain, "seGain"),
    }),
  });
}

function encodeFloat32(value: number, label: string): SimulatorTransportFloat32Bits {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new Error(`Simulator transport ${label} requires one finite numeric value.`);
  }
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setFloat32(0, Math.fround(value), false);
  return `0x${view.getUint32(0, false).toString(16).padStart(8, "0").toUpperCase()}`;
}

function decodeFloat32(value: SimulatorTransportFloat32Bits, label: string): number {
  if (typeof value !== "string" || !/^0x[0-9a-f]{8}$/i.test(value)) {
    throw new Error(`Simulator transport ${label} requires one 32-bit hexadecimal payload.`);
  }
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setUint32(0, Number.parseInt(value.slice(2), 16), false);
  const decoded = view.getFloat32(0, false);
  if (!Number.isFinite(decoded)) {
    throw new Error(`Simulator transport ${label} cannot decode NaN or infinity.`);
  }
  return decoded;
}
