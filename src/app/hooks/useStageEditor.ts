import { useEffect, useMemo, useState } from "react";
import type { StageAction } from "../../simulator/engine/data/stageCommand";
import type { StageScore } from "../stageCommandEdits";

export type StageEditor = ReturnType<typeof useStageEditor>;

export function useStageEditor(projectId: string, score: StageScore | undefined, edit: (next: StageScore) => void) {
  const [active, setActive] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tool, setTool] = useState<StageAction["action"] | null>(null);
  const [selected, select] = useState<ReadonlySet<string>>(new Set());
  const selection = useMemo(() => score?.filter(note => selected.has(note.id)) ?? [], [score, selected]);
  const remove = () => {
    if (score && selection.length) edit(score.filter(note => !selected.has(note.id)));
  };
  useEffect(() => { select(new Set()); }, [score, active]);
  useEffect(() => {
    setActive(false);
    setExpanded(false);
    setTool(null);
  }, [projectId]);

  return { active, setActive, score, edit, expanded, setExpanded, tool, selected, select, selection, remove,
    arm(action: StageAction["action"]) {
      setTool(tool === action ? null : action);
      select(new Set());
    },
  };
}
