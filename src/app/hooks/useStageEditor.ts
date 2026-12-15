import { useEffect, useMemo, useRef, useState } from "react";
import type { CharacterTrack, StageAction } from "../../simulator/engine/data/stageCommand";
import { transferStageCommands, type StageScore } from "../stageCommandEdits";

export type StageEditor = ReturnType<typeof useStageEditor>;

export function useStageEditor(projectId: string, score: StageScore | undefined, edit: (next: StageScore) => void) {
  const [active, setActive] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tool, setTool] = useState<StageAction["action"] | null>(null);
  const [selected, select] = useState<ReadonlySet<string>>(new Set());
  const [marquee, setMarquee] = useState(false);
  const [multi, setMulti] = useState(false);
  const [targets, setTargets] = useState<CharacterTrack[]>([]);
  const [clipboard, setClipboard] = useState<StageScore>([]);
  const [pasting, setPasting] = useState(false);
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
      setMarquee(false);
    } else {
      edit(transferStageCommands(score, clipboard, beat - clipboard[0]!.beat, true));
      setPasting(false);
    }
  };
  useEffect(() => { select(new Set()); setPasting(false); }, [score, active]);
  useEffect(() => {
    setActive(false);
    setExpanded(false);
    setTargets([]);
    setClipboard([]);
    setTool(null);
    setMulti(false);
    setMarquee(false);
  }, [projectId]);

  return { active, setActive, score, edit, expanded, tool, selected, selection, remove, choose,
    multi, setMulti, marquee, targets, setTargets, clipboard, pointer, pasting, paste,
    copy() { if (selection.length) setClipboard(selection); },
    toggleMarquee() { setMarquee(!marquee); setTool(null); setPasting(false); },
    toggleExpanded() {
      if (expanded && score) {
        // A partially selected beat becomes one whole five-member block when folded.
        const beats = new Set(selection.filter(note => note.track.startsWith("chara")).map(note => note.beat));
        select(new Set(score.filter(note => selected.has(note.id) ||
          (note.track.startsWith("chara") && beats.has(note.beat))).map(note => note.id)));
      }
      setExpanded(!expanded);
    },
    arm(action: StageAction["action"]) {
      setTool(tool === action ? null : action);
      setMarquee(false);
      setPasting(false);
      select(new Set());
    },
  };
}
