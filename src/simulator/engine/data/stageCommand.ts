import profile from "../../../data/simulator/stagePsyllium.json";

export type StagePsylliumCommand = keyof typeof profile.commandMotions | keyof typeof profile.commandColors;

export const characterTracks = ["chara1", "chara2", "chara3", "chara4", "chara5"] as const;
export const characterMotions = { zun: "chara_zun", wave: "chara_wave" } as const;
export const musicSections = ["sabi", "default"] as const;

export type CharacterTrack = typeof characterTracks[number];
export type CharacterAction = keyof typeof characterMotions;
type PsylliumAction = StagePsylliumCommand extends `psy_${infer Action}` ? Action : never;

export type StageAction =
  | { readonly track: CharacterTrack; readonly action: CharacterAction }
  | { readonly track: "psyllium"; readonly action: PsylliumAction }
  | { readonly track: "music"; readonly action: typeof musicSections[number] };

/** Presentation input after chart construction, on the same position axis as notes. */
export type StageCommandNote = StageAction & { readonly absolutePosition: number };

export function isStageAction(value: { track?: unknown; action?: unknown }): value is StageAction {
  const { track, action } = value;
  if (typeof action !== "string") return false;
  if (track === "psyllium") return isStagePsylliumCommand(`psy_${action}`);
  if (track === "music") return musicSections.some(section => section === action);
  return characterTracks.some(slot => slot === track) && Object.prototype.hasOwnProperty.call(characterMotions, action);
}

export function isStagePsylliumCommand(value: unknown): value is StagePsylliumCommand {
  return typeof value === "string" && (Object.prototype.hasOwnProperty.call(profile.commandMotions, value) || Object.prototype.hasOwnProperty.call(profile.commandColors, value));
}

/** The two sides of the light stick column can be written independently. */
export function stageSlot(note: StageAction): string {
  return note.track === "psyllium" ? (note.action.startsWith("color_") ? "color" : "move") : note.track;
}

export function stageCell(note: StageAction & { beat: number }): string {
  return note.beat + "/" + stageSlot(note);
}
