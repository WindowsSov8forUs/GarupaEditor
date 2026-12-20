import { useEffect, useMemo, useRef, useState } from "react";
import type { StageAction } from "../../simulator/engine/data/stageCommand";
import { removeRightClickedStageCommands, stageColumns, stageDimmedColumns, transferStageCommands, type StageGroup, type StageScore } from "../stageCommandEdits";

export type StageColor = Extract<StageAction["action"], `color_${string}`>;
export type StageEditor = ReturnType<typeof useStageEditor>;

export function useStageEditor(
  projectId: string,
  score: StageScore | undefined,
  edit: (next: StageScore | undefined) => void,
  pasting: boolean,
  setPasting: (next: boolean) => void,
) {
  const [viewActive, setActive] = useState(false);
  const enabled = score !== undefined;
  const active = enabled && viewActive;
  const [expandedGroup, setExpandedGroup] = useState<StageGroup | null>(null);
  const [color, setColor] = useState<StageColor>("color_default");
  const [tool, setTool] = useState<StageAction["action"] | null>(null);
  const [selected, select] = useState<ReadonlySet<string>>(new Set());
  const [clipboard, setClipboard] = useState<StageScore>([]);
  const [dragging, setDragging] = useState<StageScore | null>(null);
  const columns = useMemo(() => stageColumns(expandedGroup), [expandedGroup]);
  const dimmed = useMemo(() => stageDimmedColumns(columns, tool, dragging), [columns, tool, dragging]);
  const pointer = useRef<number | null>(null);
  const selection = useMemo(() => score?.filter(note => selected.has(note.id)) ?? [], [score, selected]);
  const remove = () => {
    if (score && selection.length) edit(score.filter(note => !selected.has(note.id)));
  };
  const choose = (items: StageScore, additive: boolean) => {
    const next = new Set<string>(additive ? selected : []);
    for (const note of items) {
      if (next.has(note.id)) next.delete(note.id);
      else next.add(note.id);
    }
    select(next);
  };
  const paste = (beat: number | null) => {
    if (!score || !clipboard.length) return;
    if (beat === null) {
      setPasting(!pasting);
      setTool(null);
    } else {
      edit(transferStageCommands(score, clipboard, beat - clipboard[0]!.beat, true));
      setPasting(false);
    }
  };
  // Moving or repainting a command keeps its id. Only prune rows removed by the edit.
  useEffect(() => {
    if (selected.size !== selection.length) select(new Set(selection.map(note => note.id)));
  }, [selected.size, selection]);
  useEffect(() => { select(new Set()); }, [projectId, active]);
  useEffect(() => {
    if (score === undefined) {
      setActive(false);
      setTool(null);
      if (viewActive) setPasting(false);
    } else if (active) {
      setPasting(false);
    }
  }, [score, active, viewActive, setPasting]);
  useEffect(() => {
    setActive(false);
    setExpandedGroup(null);
    setDragging(null);
    setClipboard([]);
    setColor("color_default");
    setTool(null);
  }, [projectId]);

  return { enabled, active, setActive, score, edit, expandedGroup, tool, selected, selection, remove, choose,
    clipboard, pointer, pasting, paste, columns, dimmed, dragging, setDragging,
    rightClick(items?: StageScore) {
      select(new Set());
      if (items && score) edit(removeRightClickedStageCommands(score, items, selected));
      else {
        setTool(null);
        setPasting(false);
      }
    },
    copy() { if (selection.length) setClipboard(selection); },
    toggleExpanded(group: StageGroup) {
      if (expandedGroup && score) {
        // Switching groups also folds the previous group. Include its whole block on each selected beat.
        const belongs = (note: StageAction) => note.track.startsWith(expandedGroup);
        const beats = new Set(selection.filter(belongs).map(note => note.beat));
        if (beats.size) select(new Set(score.filter(note => selected.has(note.id) ||
          (belongs(note) && beats.has(note.beat))).map(note => note.id)));
      }
      setExpandedGroup(expandedGroup === group ? null : group);
    },
    color,
    applyColor(next: StageColor) {
      setColor(next);
      setTool(next);
      setPasting(false);
    },
    arm(action: StageAction["action"]) {
      setTool(tool === action ? null : action);
      setPasting(false);
    },
  };
}
