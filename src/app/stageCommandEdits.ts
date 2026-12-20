import { createId } from "../chartCore";
import type { ProjectStageCommand } from "../project/chartProject";
import { characterTracks, isStageAction, stageCell, stageSlot, type StageAction } from "../simulator/engine/data/stageCommand";

export type StagePlacement = StageAction & { readonly beat: number };
export type StageScore = readonly ProjectStageCommand[];

export type StageGroup = "chara" | "psyllium";

export function stageColumns(group: StageGroup | null): string[] {
  return [
    ...(group === "chara" ? characterTracks : ["all"]),
    ...(group === "psyllium" ? ["move", "color"] : ["psyllium"]),
    "music",
  ];
}

/** The same targets drive placement, the pointer preview and which columns accept input. */
export function stageToolActions(slot: string, action: StageAction["action"]): StageAction[] {
  const tracks = slot === "all" ? characterTracks : [slot === "color" || slot === "move" ? "psyllium" : slot];
  const actions: StageAction[] = [];
  for (const track of tracks) {
    const choice = { track, action };
    if (isStageAction(choice) && (slot === "all" || slot === "psyllium" || stageSlot(choice) === slot)) actions.push(choice);
  }
  return actions;
}

/** A drag keeps its source columns active even when the destination is out of bounds. */
export function stageDimmedColumns(columns: readonly string[], tool: StageAction["action"] | null, dragging: StageScore | null): boolean[] {
  if (!dragging) return columns.map(slot => tool !== null && !stageToolActions(slot, tool).length);
  const active = new Set<string>();
  for (const note of dragging) {
    const slot = stageSlot(note);
    active.add(columns.includes(slot) ? slot : note.track === "psyllium" ? "psyllium" : "all");
  }
  return columns.map(slot => !active.has(slot));
}

/** Order within a beat is significant, including when restoring a saved undo stack. */
export function sameStageCommands(a?: StageScore, b?: StageScore): boolean {
  if (a === b) return true;
  return !!a && !!b && a.length === b.length && a.every((note, index) => {
    const other = b[index]!;
    return note.id === other.id && note.beat === other.beat && note.track === other.track && note.action === other.action;
  });
}

/** A folded block represents every command shown together at this beat. */
export function removeRightClickedStageCommands(score: StageScore, blockItems: StageScore, selected: ReadonlySet<string>): StageScore {
  if (!blockItems.length) return score;
  const removed = blockItems.every(item => selected.has(item.id)) ? selected : new Set(blockItems.map(item => item.id));
  return score.filter(item => !removed.has(item.id));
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
