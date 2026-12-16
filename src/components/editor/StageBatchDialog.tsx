import { useMemo, useState } from "react";
import { OriginalTransferDialog } from "../OriginalTransferDialog";
import { OriginalFormButton, OriginalFormInput, OriginalFormSubtitle } from "../OriginalFormParts";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalRadioOptions } from "../OriginalRadioOptions";
import { characterTracks, stageCell, type CharacterAction, type CharacterTrack } from "../../simulator/engine/data/stageCommand";
import { paintStageCommands, type StagePlacement } from "../../app/stageCommandEdits";
import type { StageEditor } from "../../app/hooks/useStageEditor";
import type { StageAxis } from "./StageBoard";
import { stageLabels, characterActions } from "./StagePalette";
import { quantizeBeat } from "../../chartCore";

export function toggleTrack(list: CharacterTrack[], track: CharacterTrack) {
  return list.includes(track) ? list.filter(item => item !== track) : [...list, track];
}

export function StageBatchDialog({ editor, axis, currentBeat, close }: {
  editor: StageEditor; axis: StageAxis; currentBeat: number; close(): void;
}) {
  const { notes, maxNoteBeat, beatsPerMeasure, beatDivision } = axis;
  const measure = (beat: number) => Math.floor(beat / beatsPerMeasure) * beatsPerMeasure;
  const first = notes.length ? notes.reduce((a, n) => Math.min(a, n.beat), Infinity) : currentBeat;
  const [tracks, setTracks] = useState<CharacterTrack[]>(editor.score && editor.expanded && editor.targets.length ? editor.targets : [...characterTracks]);
  const [action, setAction] = useState<CharacterAction>("zun");
  const [fields, setFields] = useState(() => [measure(Math.max(0, first)),
    Math.min(axis.totalBeats, measure(notes.length ? maxNoteBeat : Math.max(0, first)) + beatsPerMeasure), 2].map(String));
  const [start, end, interval] = fields.map(v => /^\d*\.?\d+$/.test(v.trim()) ? Math.round(Number(v) * beatDivision) : NaN);
  const endBeat = Number(fields[1]);
  const cells = useMemo(() => new Set(editor.score?.map(stageCell)), [editor.score]);
  const preview = useMemo(() => {
    if (!tracks.length) return "请至少选择一名角色";
    if (endBeat > axis.totalBeats) return "结束拍超出谱面范围";
    if (![start, end, interval].every(Number.isSafeInteger) || start < 0 || end <= start || interval < 1)
      return "请检查起止拍与间隔，间隔至少为一个细分格";
    const count = Math.ceil((end - start) / interval);
    const placements: StagePlacement[] = [];
    let replaced = 0;
    for (let i = 0; i < count; i++) {
      const beat = quantizeBeat((start + i * interval) / beatDivision, beatDivision);
      for (const track of characterTracks) if (tracks.includes(track)) {
        const note = { beat, track, action };
        if (cells.has(stageCell(note))) replaced++;
        placements.push(note);
      }
    }
    return { placements, replaced };
  }, [action, tracks, start, end, interval, beatDivision, cells, endBeat, axis.totalBeats]);

  return <OriginalTransferDialog open title="批量生成" onClose={close}>
    <div className="transfer-body">
      <div className="transfer-page stage-batch">
        <OriginalFormSubtitle text="角色位置" />
        <div className="stage-targets">
          {characterTracks.map((track, i) => <OriginalCheckBox key={track} labelWidth={40} checked={tracks.includes(track)} label={String(i + 1)}
            onChange={() => setTracks(toggleTrack(tracks, track))} />)}
        </div>
        <div className="stage-range">
          {["起始拍", "结束拍（不含）", "间隔（拍）"].map((label, i) => <div key={label}>
            {label}
            <OriginalFormInput type="text" inputMode="decimal" aria-label={label} value={fields[i]}
              onChange={e => setFields(fields.map((value, j) => j === i ? e.target.value : value))} />
          </div>)}
        </div>
        <OriginalRadioOptions ariaLabel="角色动作" options={characterActions.map(a => stageLabels[a])} columns={2}
          value={characterActions.indexOf(action)} onChange={i => setAction(characterActions[i]!)} />
        <div>按当前分度吸附。遇到变速时，每两拍生成的摆动可能与自动摆动不同。</div>
        <strong>{typeof preview === "string" ? preview :
          `新增 ${preview.placements.length - preview.replaced} 条，替换 ${preview.replaced} 条`}</strong>
      </div>
      <div className="transfer-actions">
        <OriginalFormButton onClick={close}>取消</OriginalFormButton>
        <OriginalFormButton tone="pink" disabled={typeof preview === "string"} onClick={() => {
          if (typeof preview !== "string") {
            editor.edit(paintStageCommands(editor.score ?? [], preview.placements));
            close();
          }
        }}>生成</OriginalFormButton>
      </div>
    </div>
  </OriginalTransferDialog>;
}
