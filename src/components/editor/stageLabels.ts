import { characterTracks, stageSlot, type StageAction } from "../../simulator/engine/data/stageCommand";
import type { StageScore } from "../../app/stageCommandEdits";

export const stageLabels: Record<StageAction["action"], string> = {
  zun: "摆动", wave: "挥手", sabi: "副歌开始", default: "副歌结束",
  move_idle: "待机", move_sway: "摇摆", move_jump: "跳跃", move_cheer: "应援",
  color_default: "默认", color_white: "白色", color_red: "红色", color_green: "绿色", color_blue: "蓝色",
  color_orange: "橙色", color_skyblue: "天蓝色", color_purple: "紫色", color_yellow: "黄色", color_pink: "粉色", color_colorful: "七彩",
};

/** Only the presentation is motion-first. Keep the original same-beat order when dragging the block. */
export function lightDisplayOrder(items: StageScore): StageScore {
  return items.length === 2 && stageSlot(items[0]!) === "color" ? [items[1]!, items[0]!] : items;
}

export function stageBlockLabel({ items, beat, mixed }: { items: StageScore; beat: number; mixed: boolean }, expanded: boolean): string {
  const first = items[0]!;
  const label = stageLabels[first.action];
  let description: string;
  if (first.track === "psyllium") {
    description = lightDisplayOrder(items).map(note =>
      (stageSlot(note) === "color" ? "荧光棒颜色：" : "荧光棒动作：") + stageLabels[note.action]).join("、");
  } else if (mixed) {
    description = characterTracks.flatMap((track, index) => {
      const item = items.find(note => note.track === track);
      return item ? [`角色 ${index + 1} ${stageLabels[item.action]}`] : [];
    }).join("、");
  } else if (first.track === "music") {
    description = label;
  } else {
    description = expanded ? `角色 ${characterTracks.indexOf(first.track) + 1} ${label}` : "全员：" + label;
  }
  return `${description}，第 ${beat} 拍`;
}
