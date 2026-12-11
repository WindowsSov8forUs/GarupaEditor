import { useEffect, useRef, useState, type ReactNode } from "react";
import recordCameraIcon from "../../assets/icons/record-camera.svg";
import { encoderUsable, probeVideoEncoders, type VideoEncoderKind } from "../../app/videoExport/videoEncoderChoice";
import { OriginalAuthoredDialog } from "../OriginalAuthoredDialog";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalPrefabModel, type OriginalComponent, type OriginalNode, type OriginalPrefab } from "../originalPrefabModel";
import liveBoostDialog from "../../data/originalLiveBoostDialogProfile.json";

/** The sizes, best first: the quality name shown for each, and its height as the row writes it (with a P). */
const RESOLUTIONS = [
  { label: "2160p", quality: "极高", lines: 2160, width: 3840, height: 2160 },
  { label: "1440p", quality: "高", lines: 1440, width: 2560, height: 1440 },
  { label: "1080p", quality: "中", lines: 1080, width: 1920, height: 1080 },
  { label: "720p", quality: "低", lines: 720, width: 1280, height: 720 },
] as const;
export type VideoRecordingResolution = typeof RESOLUTIONS[number]["label"];
/** The quality name of a size (极高, 高, 中, 低). */
export const recordingQualityName = (resolution: VideoRecordingResolution) =>
  RESOLUTIONS.find(item => item.label === resolution)!.quality;
const RESOLUTION_LABELS: readonly string[] = RESOLUTIONS.map(item => item.label);
/** The opening before the chart and the exit after its last note (about 5 s and 3.5 s): the estimate's remainder. */
const OPENING_AND_EXIT_SECONDS = 9;

/**
 * LIVE BOOST消费设定 (LiveBoostExpendDialog): its four choice rows are the sizes. Its 全消费 section (caption bar, row
 * and note) is left out, since the 录制 mode on 演出准备 is the switch, and the window closes up over it.
 */
const SOURCE = liveBoostDialog.prefab as unknown as OriginalPrefab;
/** Each size row's base (top-left pivot), under which the row's own cover goes. */
const ROW_BASES = [29, 122, 61, 93] as const;
const ROW_COVER_TEXT = "当前编码器不支持该质量。";
/**
 * The 全消费 row's own grey-out cover (GrayoutCover: a black bar the row's size and its white caption), copied onto
 * each size row: a quality the chosen encoder cannot take is covered alone, as 全消费 is when it cannot be used. The
 * cover's bar is left-middle pivoted on the row's left edge, 36 below its top (as on the 全消费 row).
 */
const { prefab: PREFAB, covers: ROW_COVERS } = (() => {
  const byId = new Map(SOURCE.nodes.map(node => [node.id, node]));
  const cover = byId.get(127)!, parts = [byId.get(25)!, byId.get(12)!];
  let nodeId = Math.max(...SOURCE.nodes.map(node => node.id));
  let transformId = Math.max(...SOURCE.nodes.map(node => node.transformId));
  let componentId = Math.max(...SOURCE.components.map(component => component.id));
  const nodes: OriginalNode[] = [...SOURCE.nodes], components: OriginalComponent[] = [...SOURCE.components];
  const covers = ROW_BASES.map(baseId => {
    const base = byId.get(baseId)!;
    const copy = (node: OriginalNode, parent: number, path: string, position = node.position) => {
      const made = { ...node, id: ++nodeId, transformId: ++transformId, parent, path: `${path}/${node.name}`, position };
      nodes.push(made);
      for (const component of SOURCE.components.filter(item => item.node === node.id && item.kind !== "BoxCollider2D")) {
        components.push({ ...component, id: ++componentId, node: made.id,
          data: component.kind === "UILabel" ? { ...component.data, mText: ROW_COVER_TEXT } : component.data });
      }
      return made;
    };
    const root = copy({ ...cover, active: false }, base.id, base.path, { ...cover.position, x: 0, y: -36 });
    for (const part of parts) copy(part, root.id, root.path);
    return root.id;
  });
  return { prefab: { ...SOURCE, nodes, components } as OriginalPrefab, covers };
})();
/**
 * Each size row's parts, top to bottom: the icon, the count (the quality name), the everyday caption, number and unit
 * (分辨率 2160 P), the event caption, number and unit (帧率 120 帧), the radio's button, its selected mark and its
 * button sprite, and the parts not used (the emphasis pill); then the nodes moved to fit the two-character name.
 */
const SIZE_ROWS = [
  { icon: 305, count: 298, caption: 297, number: 306, unit: 307, eventCaption: 301, eventNumber: 299, eventUnit: 304,
    button: 419, mark: 36, buttonSprite: 416, hidden: [14],
    at: { separator: 33, count: 31, everyday: 26, number: 30, unit: 37, event: 28, eventNumber: 39, eventUnit: 35 } },
  { icon: 403, count: 396, caption: 390, number: 402, unit: 404, eventCaption: 398, eventNumber: 395, eventUnit: 400,
    button: 325, mark: 113, buttonSprite: 330, hidden: [89],
    at: { separator: 110, count: 108, everyday: 119, number: 109, unit: 116, event: 121, eventNumber: 118, eventUnit: 114 } },
  { icon: 336, count: 348, caption: 347, number: 337, unit: 338, eventCaption: 342, eventNumber: 349, eventUnit: 340,
    button: 382, mark: 66, buttonSprite: 385, hidden: [51],
    at: { separator: 75, count: 72, everyday: 64, number: 71, unit: 69, event: 62, eventNumber: 67, eventUnit: 65 } },
  { icon: 365, count: 372, caption: 378, number: 366, unit: 364, eventCaption: 371, eventNumber: 374, eventUnit: 367,
    button: 335, mark: 101, buttonSprite: 353, hidden: [83],
    at: { separator: 102, count: 106, everyday: 94, number: 105, unit: 97, event: 92, eventNumber: 98, eventUnit: 100 } },
] as const;
/**
 * The name is two characters where the original's count is one digit: the divider moves right by 20 (132 → 152) and
 * the name centres between the icon's edge (62) and it. The parts after it take the 20 from their gaps, so the frame
 * rate and the radio stay where they were (row coordinates; the numbers and units are placed by their right edges).
 */
const ROW_X = { separator: 152, count: 107, everyday: 169, number: 304, unit: 335, event: 438, eventNumber: 276, eventUnit: 309 };
/**
 * Without the 全消费 section the window closes up by its height, from the note under the rows to the section's own note
 * (measured on screen: 154): the OK button keeps its distance from the note and from the window's bottom edge, and the
 * window stays centred, so the content above moves down by half.
 */
const CLOSED_UP = 154;
const WINDOW_HEIGHT = 720, HEADER_Y = 314, OK_Y = -292;
/** The note under the rows: its anchors on the window. */
const NOTE = SOURCE.components.find(component => component.id === 334)!.data as unknown as
  Record<"bottomAnchor" | "topAnchor", { absolute: number } & Record<string, unknown>>;
const TEXT_GRAY = { r: 80 / 255, g: 80 / 255, b: 80 / 255, a: 1 };
/** The original's caption under the rows is centred across the window: 960 wide from -480. */
const CENTRED_NOTE = { mAlignment: 2, mWidth: 960, mFontSize: 20, mColor: TEXT_GRAY };

const formatMinutes = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export interface VideoRecordingSettings {
  readonly resolution: VideoRecordingResolution;
}

export interface VideoRecordingRequest {
  readonly width: number;
  readonly height: number;
  /** The encoder chosen in 系统设置 (null when this device has none). */
  readonly encoder: VideoEncoderKind | null;
  readonly signal: AbortSignal;
  /** The video time written so far. */
  onProgress(seconds: number): void;
  /** The recording begins: on desktop once the user has chosen where to save it, which is asked first. */
  onStarted(): void;
}

/** 录制设定 in 演出准备's 录制 mode: the video's size (the frame rate is the 游玩 setting's). */
export function VideoRecordingSettingsDialog({ open, onClose, fps, encoder, settings, onConfirm }: {
  open: boolean;
  onClose(): void;
  fps: 60 | 120;
  /** The encoder chosen in 系统设置 (null: this device has none; undefined: not known yet). */
  encoder?: VideoEncoderKind | null;
  settings: VideoRecordingSettings;
  onConfirm(settings: VideoRecordingSettings): void;
}) {
  // The choices start from the settings in use; the opener remounts the dialog for each opening. Closing without OK
  // (the mask, back) leaves them as they were.
  const [resolution, setResolution] = useState(Math.max(0, RESOLUTION_LABELS.indexOf(settings.resolution)));
  // Whether the chosen encoder takes each size at this frame rate; a size it cannot take is covered and not chosen.
  const [encodable, setEncodable] = useState<readonly boolean[] | null>(null);
  useEffect(() => {
    if (!open || encoder === undefined) return;
    let current = true;
    void Promise.all(RESOLUTIONS.map(item => probeVideoEncoders(item.width, item.height, fps)))
      .then(all => { if (current) setEncodable(all.map(support => encoder !== null && encoderUsable(encoder, support))); });
    return () => { current = false; };
  }, [open, fps, encoder]);
  const confirm = () => {
    onConfirm({ resolution: RESOLUTIONS[resolution]?.label ?? settings.resolution });
    onClose();
  };
  const nodes: Record<number, { active?: boolean; x?: number; y?: number }> = {
    4: { active: false },
    // The note under the rows (the original's 所持数 note, shown by its runtime).
    47: { active: true },
    // No 全消费 section, nor the cover it puts over the rows; the window closes up over the section.
    60: { active: false }, 123: { active: false },
    10: { y: HEADER_Y - CLOSED_UP / 2 }, 9: { y: -CLOSED_UP / 2 }, 22: { y: OK_Y + CLOSED_UP / 2 },
  };
  const components: Record<number, Record<string, unknown>> = {
    280: { mText: "录制设定" },
    // The note is anchored to the window's centre, so it moves down with the body by its anchors.
    334: { ...CENTRED_NOTE, mText: "※帧率将随设定中帧率决定。录制内容不会包括结算场景。",
      bottomAnchor: { ...NOTE.bottomAnchor, absolute: NOTE.bottomAnchor.absolute - CLOSED_UP / 2 },
      topAnchor: { ...NOTE.topAnchor, absolute: NOTE.topAnchor.absolute - CLOSED_UP / 2 } },
    282: { mHeight: WINDOW_HEIGHT - CLOSED_UP },
  };
  const buttons: Record<number, { label: string; action(): void; role?: "radio" | "checkbox"; selected?: boolean; disabled?: boolean }> = {
    290: { label: "OK", action: confirm },
  };
  const cameraIcon = <img src={recordCameraIcon} alt="" draggable={false}
    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />;
  const textures: Record<number, ReactNode> = {};
  SIZE_ROWS.forEach((row, index) => {
    const item = RESOLUTIONS[index];
    for (const id of row.hidden) nodes[id] = { active: false };
    for (const part of Object.keys(ROW_X) as (keyof typeof ROW_X)[]) nodes[row.at[part]] = { x: ROW_X[part] };
    // The camera in the MV icon's place (the box the row authors for it).
    components[row.icon] = { mWidth: 48, mHeight: 44 };
    textures[row.icon] = cameraIcon;
    components[row.count] = { mText: item.quality };
    components[row.caption] = { mText: "分辨率" };
    components[row.number] = { mText: String(item.lines), mWidth: 100 };
    components[row.unit] = { mText: "P" };
    components[row.eventCaption] = { mText: "帧率" };
    components[row.eventNumber] = { mText: String(fps) };
    components[row.eventUnit] = { mText: "帧" };
    // The radios over their row bases (a depth tie the original's draw order settles but ours does not).
    components[row.buttonSprite] = { mDepth: 11 };
    nodes[row.mark] = { active: resolution === index };
    nodes[ROW_COVERS[index]!] = { active: encodable?.[index] === false };
    buttons[row.button] = { label: `${item.quality} ${item.lines}P`, role: "radio", selected: resolution === index,
      disabled: encodable?.[index] === false, action: () => setResolution(index) };
  });
  const model = new OriginalPrefabModel(PREFAB, { nodes, components });
  return <OriginalAuthoredDialog open={open} model={model} bindings={{ buttons, textures }} onClose={onClose} />;
}

/**
 * A recording run: `record` starts it at the chosen size and resolves when it ends, however it ends (the export
 * reports its result itself); `dialog` shows its progress with 取消 meanwhile.
 */
export function useVideoRecording(chartSeconds: number) {
  /** The whole seconds of video written, while a recording runs. */
  const [progress, setProgress] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const record = (resolution: VideoRecordingResolution, encoder: VideoEncoderKind | null,
    run: (request: VideoRecordingRequest) => Promise<void>) => {
    // One recording at a time: a second 录制开始 while the save location is still being chosen does nothing.
    if (controller.current) return Promise.resolve();
    const chosen = RESOLUTIONS.find(item => item.label === resolution) ?? RESOLUTIONS[2];
    const abort = new AbortController();
    controller.current = abort;
    let shown = 0;
    // The 录制 window (and its 取消) opens once the recording begins, not while the desktop save window is open:
    // 取消 cannot close that window, so it would wait on it.
    return run({
      width: chosen.width, height: chosen.height, encoder, signal: abort.signal,
      onStarted: () => setProgress(0),
      onProgress: seconds => { const whole = Math.floor(seconds); if (whole !== shown) { shown = whole; setProgress(whole); } },
    }).finally(() => {
      controller.current = null;
      setProgress(null);
      setCancelling(false);
    });
  };
  const cancel = () => {
    if (!controller.current || cancelling) return;
    setCancelling(true);
    controller.current.abort();
  };
  const total = chartSeconds + OPENING_AND_EXIT_SECONDS;
  const percent = Math.min(99, Math.floor((progress ?? 0) / total * 100));
  const dialog = <OriginalChoiceDialog open={progress !== null} title="录制" busy={cancelling} onClose={cancel}
    message={cancelling ? "正在取消……" : `正在录制 ${percent}%\n${formatMinutes(progress ?? 0)} / 约 ${formatMinutes(total)}`}
    choices={[{ label: "取消", action: cancel }]} />;
  return { record, dialog };
}
