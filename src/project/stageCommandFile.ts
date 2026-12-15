import { createId } from "../chartCore";
import { isRecord } from "../isRecord";
import { UserFacingError } from "../services/userFacingError";
import { isStageAction, stageCell } from "../simulator/engine/data/stageCommand";
import type { ProjectStageCommand } from "./chartProject";

function validCommand(note: unknown): note is ProjectStageCommand {
  return isRecord(note) && typeof note.id === "string" && note.id.length > 0
    && typeof note.beat === "number" && Number.isFinite(note.beat) && isStageAction(note);
}

const FORMAT = "GarupaEditor.StageCommands";
const VERSION = 1;

export function validateStageCommands(value: unknown, standalone = false): asserts value is ProjectStageCommand[] {
  if (!Array.isArray(value)) throw new UserFacingError(standalone ? "指令谱文件缺少指令列表。" : "工程文件中的舞台命令已损坏。");
  const ids = new Set<string>();
  const slots = standalone ? new Map<string, number>() : null;
  let previous = 0;
  for (const [index, note] of value.entries()) {
    if (!validCommand(note) || ids.has(note.id) || note.beat < previous) {
      throw new UserFacingError(standalone
        ? `第 ${index + 1} 条指令无效，请检查编号、拍数顺序、轨道和动作。`
        : "工程文件中的舞台命令已损坏。");
    }
    ids.add(note.id);
    previous = note.beat;
    if (slots) {
      const key = stageCell(note);
      const first = slots.get(key);
      if (first !== undefined) {
        throw new UserFacingError(`第 ${index + 1} 条指令与第 ${first} 条指令在第 ${previous} 拍冲突。请删除其中一条后重新导入。`);
      }
      slots.set(key, index + 1);
    }
  }
}

export function encodeStageFile(stageCommands: readonly ProjectStageCommand[]): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, stageCommands }, null, 2);
}

export function decodeStageFile(text: string): ProjectStageCommand[] {
  let data: unknown;
  try { data = JSON.parse(text); }
  catch { throw new UserFacingError("指令谱文件的 JSON 格式有误，请检查后重新导入。"); }
  if (!isRecord(data) || data.format !== FORMAT) throw new UserFacingError("请选择 .stage.json 格式的指令谱文件。");
  if (data.version !== VERSION) throw new UserFacingError("不支持此版本的指令谱，请更新 GarupaEditor 后重试。");
  validateStageCommands(data.stageCommands, true);
  return data.stageCommands.map(({ beat, track, action }) =>
    ({ id: createId(), beat, track, action } as ProjectStageCommand));
}
