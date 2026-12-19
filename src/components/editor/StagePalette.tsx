import { useState } from "react";
import { OriginalFormButton } from "../OriginalFormParts";
import { OriginalRadioOptions } from "../OriginalRadioOptions";
import { OriginalTransferDialog } from "../OriginalTransferDialog";
import { PaletteGroup, paletteHeight } from "./PaletteGroup";
import { stageLabels } from "./stageLabels";
import type { StageColor, StageEditor } from "../../app/hooks/useStageEditor";
import { characterMotions, musicSections, type CharacterAction, type StageAction } from "../../simulator/engine/data/stageCommand";
import profile from "../../data/simulator/stagePsyllium.json";
import { OriginalSquareRadioButton, ORIGINAL_SQUARE_RADIO_BOUNDS as bounds } from "../OriginalSquareRadioButton";

type Action = StageAction["action"];
const psyActions = (source: object) => Object.keys(source).map(name => name.slice(4) as Action);
export function swatch(action: Action): string {
  const rgb = profile.commandColors[`psy_${action}` as keyof typeof profile.commandColors];
  const colors = rgb.map(row => "rgb(" + row.slice(0, 3).map(v => Math.round(v * 255)).join(",") + ")");
  return colors.length > 1 ? "linear-gradient(125deg," + colors.join(",") + ")" : colors[0]!;
}

const characterActions = Object.keys(characterMotions) as CharacterAction[];
const motions = psyActions(profile.commandMotions);
const colors = psyActions(profile.commandColors) as StageColor[];
const colorLabels = colors.map(action => stageLabels[action]);
const colorTitle = "荧光棒颜色";
export const stagePaletteHeight = paletteHeight(characterActions.length, motions.length, 1, musicSections.length);

export function StagePalette({ editor }: { editor: StageEditor }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(0);
  const close = () => setOpen(false);
  const button = (action: Action) => {
    const label = stageLabels[action], selected = editor.tool === action;
    const color = action === editor.color;
    const click = () => {
      if (!color || !selected) editor.arm(action);
      else {
        setDraft(colors.indexOf(editor.color));
        setOpen(true);
      }
    };
    return <div className="editor-note-button-slot" key={action} title={label}>
      <div className="original-prefab-origin" style={{ isolation: "isolate", left: -bounds.x, top: -bounds.y }}>
        <OriginalSquareRadioButton label={label} selected={selected} onClick={click} textX={color ? 13 : 1} />
      </div>
      {color && <span className="stage-swatch" style={{ background: swatch(action), left: bounds.width / 2 - label.length * 10 - 12 }} />}
    </div>;
  };
  return <>
    <PaletteGroup title="角色动作">{characterActions.map(button)}</PaletteGroup>
    <PaletteGroup title="荧光棒动作">{motions.map(button)}</PaletteGroup>
    <PaletteGroup title={colorTitle}>{button(editor.color)}</PaletteGroup>
    <PaletteGroup title="乐段">{musicSections.map(button)}</PaletteGroup>
    <OriginalTransferDialog open={open} title={colorTitle} fitContent onClose={close}>
      <div className="transfer-body">
        <div className="transfer-page stage-color-options">
          <OriginalRadioOptions ariaLabel={colorTitle} columns={1} widthMargin={420} options={colorLabels}
            value={draft} onChange={setDraft} renderOption={index =>
              <span className="stage-color-preview" style={{ background: swatch(colors[index]!) }} />} />
        </div>
        <div className="transfer-actions">
          <OriginalFormButton onClick={close}>取消</OriginalFormButton>
          <OriginalFormButton tone="pink" onClick={() => { editor.applyColor(colors[draft]!); close(); }}>确定</OriginalFormButton>
        </div>
      </div>
    </OriginalTransferDialog>
  </>;
}
