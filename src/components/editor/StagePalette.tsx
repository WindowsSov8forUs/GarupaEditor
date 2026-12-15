import type { StageEditor } from "../../app/hooks/useStageEditor";
import { characterMotions, musicSections, type CharacterAction, type StageAction } from "../../simulator/engine/data/stageCommand";
import profile from "../../data/simulator/stagePsyllium.json";
import { OriginalSquareRadioButton, ORIGINAL_SQUARE_RADIO_BOUNDS as bounds } from "../OriginalSquareRadioButton";

type Action = StageAction["action"];
export const stageLabels: Record<Action, string> = {
  zun: "摆动", wave: "挥手", sabi: "副歌开始", default: "副歌结束",
  move_idle: "待机", move_sway: "摇摆", move_jump: "跳跃", move_cheer: "应援",
  color_default: "默认", color_white: "白色", color_red: "红色", color_green: "绿色", color_blue: "蓝色",
  color_orange: "橙色", color_skyblue: "天蓝色", color_purple: "紫色", color_yellow: "黄色", color_pink: "粉色", color_colorful: "七彩",
};
const psyActions = (source: object) => Object.keys(source).map(name => name.slice(4) as Action);
export function swatch(action: Action): string {
  const rgb = profile.commandColors[`psy_${action}` as keyof typeof profile.commandColors];
  const colors = rgb.map(row => "rgb(" + row.slice(0, 3).map(v => Math.round(v * 255)).join(",") + ")");
  return colors.length > 1 ? "linear-gradient(125deg," + colors.join(",") + ")" : colors[0]!;
}

export const characterActions = Object.keys(characterMotions) as CharacterAction[];
const groups: { title: string; actions: readonly Action[]; colors?: boolean }[] = [
  { title: "角色动作", actions: characterActions },
  { title: "荧光棒动作", actions: psyActions(profile.commandMotions) },
  { title: "荧光棒颜色", actions: psyActions(profile.commandColors), colors: true },
  { title: "乐段（仅标记）", actions: musicSections },
];
const headingHeight = 34;
const gap = 8;
const size = bounds.width / 2;
export const paletteHeight = groups.reduce((height, group) => height + headingHeight + gap
  + Math.ceil(group.actions.length / (group.colors ? 4 : 2)) * (group.colors ? size : bounds.height + gap), 0);

export function StagePalette({ editor }: { editor: StageEditor }) {
  return groups.map(({ actions, colors, title }) => <div key={title} className="stage-palette">
    <div style={{ lineHeight: headingHeight + "px", marginBottom: gap }}>{title}</div>
    <div role="radiogroup" aria-label={title} style={{ display: "grid", gridTemplateColumns: colors ? "repeat(4,1fr)" : "1fr 1fr",
      gap: colors ? 0 : gap, paddingBottom: colors ? 0 : gap }}>
      {actions.map(action => {
        const label = stageLabels[action], selected = editor.tool === action;
        return colors ? <button key={action} type="button" data-input-only role="radio" aria-checked={selected} title={label} aria-label={label}
          className="stage-swatch" style={{ height: size }} disabled={!editor.score} onClick={() => editor.arm(action)}>
          <span style={{ background: swatch(action) }} />
        </button> : <div className="editor-note-button-slot" key={action}>
          <div className="original-prefab-origin" style={{ left: -bounds.x, top: -bounds.y }}>
            <OriginalSquareRadioButton label={label} selected={selected} disabled={!editor.score} onClick={() => editor.arm(action)} />
          </div>
        </div>;
      })}
    </div>
  </div>);
}
