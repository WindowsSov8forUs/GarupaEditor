import { memo, useMemo } from "react";
import { DEFAULT_PLAYBACK_WINDOW_PRESET_ID, DEFAULT_WINDOW_PRESET_ID, type WindowPreset } from "../chartCore";
import { isDesktopRuntime } from "../app/mobileRuntime";
import { effectiveRecordingEncoder, type VideoEncoderKind } from "../app/videoExport/videoEncoderChoice";
import { OriginalPageViewport, type OriginalPageScrollState } from "./OriginalPageViewport";
import { OriginalPrefabView, type OriginalButtonBinding, type OriginalSliderBinding, type OriginalViewBindings } from "./OriginalPrefabView";
import { OriginalPrefabModel, ORIGINAL_PREFABS, type OriginalData, type OriginalOverrides } from "./originalPrefabModel";
import { originalSoundVolumeLabel } from "./originalSettingsValues";
import { OriginalScrollPopupList, originalScrollPopupBox } from "./OriginalScrollPopupList";
import { useRecordingEncoders } from "./useRecordingEncoders";

export interface OriginalWindowDraft {
  /** Editor and simulator window preset ids (desktop only). */
  window: string;
  playbackWindow: string;
}

export interface OriginalEditorSettingsPageProps {
  windowPresetId: string;
  playbackWindowPresetId: string;
  windowPresets: readonly WindowPreset[];
  recordingEncoder: VideoEncoderKind;
  masterVolumePercent: number;
  scrollState?: OriginalPageScrollState;
  onWindowChange: (change: (previous: OriginalWindowDraft) => OriginalWindowDraft) => void;
  onRecordingEncoderChange: (encoder: VideoEncoderKind) => void;
  onMasterVolumeChange: (percent: number) => void;
}

const systemSource = new OriginalPrefabModel(ORIGINAL_PREFABS.systemtabpage!);
const windowPageSource = new OriginalPrefabModel(ORIGINAL_PREFABS.livesettingstabpage!);
const windowContentPath = "Contents/ScrollView/Contents";
const windowContentId = windowPageSource.nodeAt(windowContentPath).id;
const rhythmNode = windowPageSource.nodeAt(`${windowContentPath}/RhythmIcon`);
const comboNode = windowPageSource.nodeAt(`${windowContentPath}/Combo`);
const hiSpeedNode = windowPageSource.nodeAt(`${windowContentPath}/RhythmIcon/HiSpeed`);
const hiSpeedBarNode = windowPageSource.nodeAt(`${windowContentPath}/RhythmIcon/HiSpeed/SubTitle/base`);
const hiSpeedBarSprite = windowPageSource.componentAt(hiSpeedBarNode.id, "UISprite")!;
const captionNode = windowPageSource.nodeAt(`${windowContentPath}/RhythmIcon/OptionPageCaption`);
const captionLabel = [...windowPageSource.components.values()].find(
  item => item.kind === "UILabel" && windowPageSource.isWithin(item.node, captionNode.id),
)!;

const measureStepperSpan = (columnPath: string) => {
  const minus = windowPageSource.rect(windowPageSource.componentAt(windowPageSource.nodeAt(`${columnPath}/Body/MinusButton`).id, "UISprite")!);
  const plus = windowPageSource.rect(windowPageSource.componentAt(windowPageSource.nodeAt(`${columnPath}/Body/PlusButton`).id, "UISprite")!);
  return { left: minus.x, width: plus.x + plus.width - minus.x };
};

const WINDOW_COLUMNS = [
  { key: "window" as const, nodeName: "NoteSize", label: "分辨率", defaultId: DEFAULT_WINDOW_PRESET_ID },
  { key: "playbackWindow" as const, nodeName: "LongNoteLineBrightness", label: "模拟器分辨率", defaultId: DEFAULT_PLAYBACK_WINDOW_PRESET_ID },
].map(({ key, nodeName, label, defaultId }) => {
  const path = `${windowContentPath}/RhythmIcon/${nodeName}`;
  const node = windowPageSource.nodeAt(path);
  const body = windowPageSource.nodeAt(`${path}/Body`);
  const titleLabel = [...windowPageSource.components.values()].find(
    item => item.kind === "UILabel" && windowPageSource.isWithin(item.node, node.id)
      && windowPageSource.nodes.get(item.node)?.path.endsWith("/SubTitle/base/label"),
  )!;
  const defaultNode = windowPageSource.nodeAt(`${path}/Body/DefaultButton`);
  return {
    key,
    label,
    defaultId,
    node,
    body,
    titleLabel,
    defaultButton: windowPageSource.componentAt(defaultNode.id, "StarUIButton")!,
    defaultSprite: windowPageSource.componentAt(defaultNode.id, "UISprite")!,
    span: measureStepperSpan(path),
  };
});

const scrollPanel = systemSource.componentAt(systemSource.nodeAt("Contents/ScrollView").id, "UIPanel")!;
const CLIP_HEIGHT = scrollPanel.data.mClipRange.w as number;
const CLIP_TOP_Y = (scrollPanel.data.mClipRange.y as number) + CLIP_HEIGHT / 2;
const measureBoundsRelY = (
  model: OriginalPrefabModel,
  rootPath: string,
  include?: (path: string, kind: string) => boolean,
) => {
  const root = model.nodeAt(rootPath);
  const rootY = model.transform(root.id).y;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of model.components.values()) {
    if (!model.isWithin(item.node, root.id) || !model.isActive(item.node)) continue;
    if (!["UISprite", "UILabel", "UITexture"].includes(item.kind)) continue;
    const node = model.nodes.get(item.node)!;
    if (include && !include(node.path, item.kind)) continue;
    const box = model.rect(item);
    maxY = Math.max(maxY, -box.y);
    minY = Math.min(minY, -(box.y + box.height));
  }
  return { min: minY - rootY, max: maxY - rootY };
};

// Keep the same top offset and section rhythm as systemtabpage (tab 4), without the old standalone CLIP_EXPAND.
const FIRST_SECTION_Y = systemSource.nodeAt("Contents/ScrollView/Contents/SystemVolumeRow").position.y;
// Match systemtabpage's authored visual gap between ROW3's slider thumb bottom and Row_System's caption top.
const row3WorldY = systemSource.transform(systemSource.nodeAt("Contents/ScrollView/Contents/SystemVolumeRow/ROW3").id).y;
const row3ThumbBottom = row3WorldY + measureBoundsRelY(
  systemSource,
  "Contents/ScrollView/Contents/SystemVolumeRow/ROW3",
  path => path.endsWith("/gauge/thumb"),
).min;
const rowSysWorldY = systemSource.transform(systemSource.nodeAt("Contents/ScrollView/Contents/Row_System").id).y;
const rowSysCaptionTop = rowSysWorldY + measureBoundsRelY(
  systemSource,
  "Contents/ScrollView/Contents/Row_System/Caption",
).max;
const SECTION_GAP = row3ThumbBottom - rowSysCaptionTop;
const CAPTION_TOP_OFFSET = measureBoundsRelY(
  systemSource,
  "Contents/ScrollView/Contents/SystemVolumeRow/ROW1/Caption",
).max;

// Both resolution columns share HiSpeed's top row y and NoteSize's body offset (eliminating the 1px prefab delta on LongNoteLineBrightness/Body).
const WINDOW_ROW_Y = hiSpeedNode.position.y;
const WINDOW_BODY_OFFSET_Y = WINDOW_COLUMNS[0]!.body.position.y;
const WINDOW_CONTROL_OFFSET_Y = WINDOW_ROW_Y + WINDOW_BODY_OFFSET_Y;
const WINDOW_POPUP_BOX = originalScrollPopupBox(WINDOW_COLUMNS[0]!.span.width);
const WINDOW_DEFAULT_BUTTON_HEIGHT = WINDOW_COLUMNS[0]!.defaultSprite.data.mHeight as number;
const WINDOW_CONTROL_DEPTH = WINDOW_COLUMNS[0]!.defaultSprite.data.mDepth as number;
// Bottom of the single window row: whichever of the dropdown hit box or 恢复默认 button sits lower.
const WINDOW_SECTION_BELOW_Y = -(WINDOW_CONTROL_OFFSET_Y - Math.max(WINDOW_POPUP_BOX.height, WINDOW_DEFAULT_BUTTON_HEIGHT) / 2);

// Align the encoder title bar and dropdown 1:1 with HiSpeed's full-width bar (1160 * 0.8 = 928, spanning -476..+452)
// and keep the same subtitle-to-control offset (-NoteSize/Body.position.y = 55) as the resolution rows above.
const encoderBarNode = systemSource.nodeAt("Contents/ScrollView/Contents/Row_System/ScreenOrientation/SubTitle/base");
const encoderBarWorld = systemSource.transform(encoderBarNode.id);
const RECORDING_ENCODER_BAR_WIDTH = hiSpeedBarSprite.data.mWidth as number;
const RECORDING_ENCODER_LIST_WIDTH = RECORDING_ENCODER_BAR_WIDTH * windowPageSource.transform(hiSpeedBarNode.id).scaleX;
const RECORDING_ENCODER_LEFT = encoderBarWorld.x;
const RECORDING_LABEL_Y = systemSource.nodeAt("Contents/ScrollView/Contents/Row_System/ScreenOrientation").position.y;
const RECORDING_ENCODER_Y = RECORDING_LABEL_Y + WINDOW_BODY_OFFSET_Y;
const RECORDING_ENCODER_BOX = originalScrollPopupBox(RECORDING_ENCODER_LIST_WIDTH);
const RECORDING_SECTION_BELOW_Y = -(RECORDING_ENCODER_Y - RECORDING_ENCODER_BOX.height / 2);
// Include BGMVolume/value label bounds so the bottom readout never clips against the scroll edge.
const VOLUME_SECTION_BELOW_Y = -measureBoundsRelY(
  systemSource,
  "Contents/ScrollView/Contents/SystemVolumeRow",
  path => !path.includes("/ROW2") && !path.includes("/ROW3"),
).min;
const BOTTOM_PADDING = scrollPanel.data.mClipSoftness.y as number;

// OriginalScrollPopupList's outer container is its hit box (width + 12 × 50), 6px wider on every side than the visual frame.
const popupHostStyle = (visualLeft: number, visualWidth: number, centerY: number) => {
  const box = originalScrollPopupBox(visualWidth);
  return {
    position: "absolute" as const,
    left: visualLeft - (box.width - visualWidth) / 2,
    top: -centerY - box.height / 2,
    zIndex: WINDOW_CONTROL_DEPTH,
    pointerEvents: "auto" as const,
  };
};

/**
 * 编辑器・模拟器设置: fifth tab inside the settings window reusing systemtabpage's clip range and controls for
 * editor-specific preferences (desktop window sizes, recording encoder, and master volume).
 */
function OriginalEditorSettingsPageInner({
  windowPresetId,
  playbackWindowPresetId,
  windowPresets,
  recordingEncoder,
  masterVolumePercent,
  scrollState,
  onWindowChange,
  onRecordingEncoderChange,
  onMasterVolumeChange,
}: OriginalEditorSettingsPageProps) {
  const desktop = isDesktopRuntime();
  const recordingEncoders = useRecordingEncoders();
  const hasRecording = recordingEncoders !== null;

  const layout = useMemo(() => {
    let cursorY = FIRST_SECTION_Y;
    const windowY = desktop ? cursorY : null;
    if (windowY !== null) cursorY = windowY - WINDOW_SECTION_BELOW_Y - SECTION_GAP - CAPTION_TOP_OFFSET;
    const recordingY = hasRecording ? cursorY : null;
    if (recordingY !== null) cursorY = recordingY - RECORDING_SECTION_BELOW_Y - SECTION_GAP - CAPTION_TOP_OFFSET;
    const volumeY = cursorY;
    cursorY = volumeY - VOLUME_SECTION_BELOW_Y;
    const contentHeight = Math.max(CLIP_HEIGHT, CLIP_TOP_Y - cursorY + BOTTOM_PADDING);
    return { windowY, recordingY, volumeY, contentHeight };
  }, [desktop, hasRecording]);

  const windowOptions = useMemo(
    () => windowPresets.map(preset => ({ key: preset.id, label: `${preset.width}x${preset.height}` })),
    [windowPresets],
  );

  const windowSection = useMemo(() => {
    if (layout.windowY === null) return undefined;
    const keptIds = new Set([captionNode.id, ...WINDOW_COLUMNS.map(col => col.node.id)]);
    const nodes: Record<number, { active?: boolean; y?: number }> = {
      [comboNode.id]: { active: false },
      [rhythmNode.id]: { y: layout.windowY },
    };
    const components: Record<number, OriginalData> = { [captionLabel.id]: { mText: "窗口" } };
    const buttons: Record<number, OriginalButtonBinding> = {};
    for (const child of windowPageSource.nodes.values()) {
      if (child.parent === rhythmNode.id && !keptIds.has(child.id)) nodes[child.id] = { active: false };
    }
    for (const col of WINDOW_COLUMNS) {
      nodes[col.node.id] = { y: WINDOW_ROW_Y };
      nodes[col.body.id] = { y: WINDOW_BODY_OFFSET_Y };
      for (const name of ["MinusButton", "PlusButton", "baseImage"]) {
        nodes[windowPageSource.nodeAt(`${col.body.path}/${name}`).id] = { active: false };
      }
      components[col.titleLabel.id] = { mText: col.label };
      buttons[col.defaultButton.id] = {
        action: () => onWindowChange(previous => ({ ...previous, [col.key]: col.defaultId })),
      };
    }
    return {
      model: new OriginalPrefabModel(windowPageSource.prefab, { nodes, components }),
      bindings: { buttons } satisfies OriginalViewBindings,
    };
  }, [layout.windowY, onWindowChange]);

  const page = useMemo(() => {
    const nodes: NonNullable<OriginalOverrides["nodes"]> extends Readonly<infer T> ? T : never = {};
    const components: Record<number, OriginalData> = {};
    const sliders: Record<number, OriginalSliderBinding> = {};
    const buttons: Record<number, OriginalButtonBinding | undefined> = {};
    const hideChildren = (path: string, names: readonly string[]) => {
      for (const name of names) nodes[systemSource.nodeAt(`${path}/${name}`).id] = { active: false };
    };
    const place = (path: string, y: number) => {
      const node = systemSource.nodeAt(path);
      nodes[node.id] = { ...nodes[node.id], y };
    };

    hideChildren("Contents/ScrollView/Contents", [
      "Row_Download",
      "UnderMultiPlayMVDownloadCaution",
      ...(layout.recordingY === null ? ["Row_System"] : []),
    ]);
    hideChildren("Contents/ScrollView/Contents/SystemVolumeRow", ["ROW2", "ROW3"]);

    if (layout.recordingY !== null) {
      const system = "Contents/ScrollView/Contents/Row_System";
      place(system, layout.recordingY);
      hideChildren(system, [
        "BatteryCaution", "LifeBoostCheck", "Description", "EnableInteractionTalkCostumeDialog",
        "AutoSelectMusicNotification", "EnableInteractionTalkCostumeDialogDescription", "ShowHiSpeedDialogCheck",
        "AutoSelectDescription", "HiSpeedDescription", "RecommendStory",
      ]);
      hideChildren(`${system}/ScreenOrientation`, ["Body"]);
      components[433] = { mText: "录制" };
      components[443] = { mText: "编码器" };
      components[418] = { mWidth: RECORDING_ENCODER_BAR_WIDTH };
    }

    place("Contents/ScrollView/Contents/SystemVolumeRow", layout.volumeY);
    components[389] = { mText: "音量" };
    components[380] = { mText: "总音量" };
    sliders[438] = {
      value: masterVolumePercent,
      label: "总音量",
      onChange: percent => {
        const next = Math.min(100, Math.max(0, Math.fround(percent / 100) * 100));
        onMasterVolumeChange(next);
      },
    };
    components[394] = { mText: originalSoundVolumeLabel(masterVolumePercent) };
    buttons[360] = { action: () => onMasterVolumeChange(100) };

    const model = new OriginalPrefabModel(systemSource.prefab, { components, nodes });
    const bindings: OriginalViewBindings = { buttons, sliders };
    return { model, bindings };
  }, [masterVolumePercent, layout.recordingY, layout.volumeY, onMasterVolumeChange]);

  const viewportLayout = useMemo(() => ({
    scroll: "Contents/ScrollView",
    content: "Contents/ScrollView/Contents",
    bar: "Contents/ScrollBar",
    contentHeight: layout.contentHeight,
  }), [layout.contentHeight]);

  const windowOverlay = useMemo(() => windowSection ? (
    <OriginalPrefabView model={windowSection.model} root={windowContentId} bindings={windowSection.bindings} />
  ) : null, [windowSection]);

  const windowPopups = useMemo(() => {
    if (layout.windowY === null) return null;
    const centerY = layout.windowY + WINDOW_CONTROL_OFFSET_Y;
    const values = { window: windowPresetId, playbackWindow: playbackWindowPresetId };
    return WINDOW_COLUMNS.map(col => (
      <div key={col.key} style={popupHostStyle(col.span.left, col.span.width, centerY)}>
        <OriginalScrollPopupList label={col.label} width={col.span.width} options={windowOptions} oneLine
          value={values[col.key]} onChange={key => onWindowChange(previous => ({ ...previous, [col.key]: key }))} />
      </div>
    ));
  }, [layout.windowY, windowOptions, windowPresetId, playbackWindowPresetId, onWindowChange]);

  const encoderPopup = useMemo(() => {
    if (layout.recordingY === null || recordingEncoders === null) return null;
    const chosen = effectiveRecordingEncoder(recordingEncoder, recordingEncoders);
    const options = recordingEncoders.length > 0
      ? recordingEncoders.map(item => ({ key: item.kind, label: item.label }))
      : [{ key: "none", label: "无可用编码器" }];
    return (
      <div style={popupHostStyle(RECORDING_ENCODER_LEFT, RECORDING_ENCODER_LIST_WIDTH, layout.recordingY + RECORDING_ENCODER_Y)}>
        <OriginalScrollPopupList label="编码器" width={RECORDING_ENCODER_LIST_WIDTH} options={options} oneLine
          value={chosen ?? "none"}
          onChange={key => { if (key === "hardware" || key === "software") onRecordingEncoderChange(key); }} />
      </div>
    );
  }, [layout.recordingY, recordingEncoders, recordingEncoder, onRecordingEncoderChange]);

  return (
    <OriginalPageViewport model={page.model} bindings={page.bindings} scrollState={scrollState} layout={viewportLayout}>
      {windowOverlay}
      {windowPopups}
      {encoderPopup}
    </OriginalPageViewport>
  );
}

export const OriginalEditorSettingsPage = memo(OriginalEditorSettingsPageInner);
