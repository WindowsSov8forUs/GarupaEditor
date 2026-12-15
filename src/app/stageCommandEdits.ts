import { createId } from "../chartCore";
import type { ProjectStageCommand } from "../project/chartProject";
import type { StageAction } from "../simulator/engine/data/stageCommand";

export type StagePlacement = StageAction & { readonly beat: number };
export type StageScore = readonly ProjectStageCommand[];

/** The two sides of the light stick column can be written independently. */
export function stageSlot(note: StagePlacement): string {
  return note.track === "psyllium" ? (note.action.startsWith("color_") ? "color" : "move") : note.track;
}

export function stageCell(note: StagePlacement): string {
  return note.beat + "/" + stageSlot(note);
}

/** Order within a beat is significant, including when restoring a saved undo stack. */
export function sameStageCommands(a?: StageScore, b?: StageScore): boolean {
  if (a === b) return true;
  return !!a && !!b && a.length === b.length && a.every((note, index) => {
    const other = b[index]!;
    return note.id === other.id && note.beat === other.beat && note.track === other.track && note.action === other.action;
  });
}

/** Paint in place, preserving existing ids and the relative order of commands on the same beat. */
export function paintStageCommands(score: StageScore, placements: readonly StagePlacement[]): StageScore {
  const pending = new Map(placements.map(note => [stageCell(note), note]));
  const result = score.map(note => {
    const key = stageCell(note);
    const change = pending.get(key);
    if (!change) return note;
    pending.delete(key);
    return note.action === change.action ? note : { ...change, id: note.id };
  });
  for (const change of pending.values()) result.push({ ...change, id: createId() });
  return result.sort(byBeat);
}

const byBeat = (a: StagePlacement, b: StagePlacement) => a.beat - b.beat;

/** Remove all sources before resolving overlaps so moving a run by one step keeps every member. */
export function transferStageCommands(score: StageScore, group: StageScore, delta: number, copy: boolean): StageScore {
  if (!group.length || (!copy && delta === 0)) return score;
  const shifted = group.map(note => ({
    ...note, beat: Number((note.beat + delta).toFixed(6)), id: copy ? createId() : note.id,
  }));
  if (shifted.some(note => note.beat < 0)) return score;
  const sources = new Set(shifted.map(note => note.id));
  const targets = new Set(shifted.map(stageCell));
  return score.filter(note => !sources.has(note.id) && !targets.has(stageCell(note))).concat(shifted).sort(byBeat);
}
