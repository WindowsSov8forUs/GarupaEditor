import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { appLog, startOperation } from "../logging/applicationLogger";
import { isNetworkUnreachable } from "../services/downloadError";
import { userFacingReason } from "../services/userFacingError";
import { DEFAULT_PLAYBACK_WINDOW_PRESET_ID, DEFAULT_WINDOW_PRESET_ID, type EditorOptionSettings, type WindowPreset } from "../chartCore";
import { isDesktopRuntime } from "../app/mobileRuntime";
import { effectiveRecordingEncoder, type VideoEncoderKind } from "../app/videoExport/videoEncoderChoice";
import { OriginalAuthoredDialog } from "./OriginalAuthoredDialog";
import { OriginalPageViewport } from "./OriginalPageViewport";
import { OriginalPrefabView, type OriginalButtonBinding, type OriginalSliderBinding, type OriginalViewBindings } from "./OriginalPrefabView";
import { OriginalPrefabModel, ORIGINAL_PREFABS, type OriginalData, type OriginalOverrides } from "./originalPrefabModel";
import { originalSoundVolumeLabel } from "./originalSettingsValues";
import { buildOriginalWindowSection, RECORDING_ENCODER_BAR_WIDTH, RECORDING_ENCODER_HOST, RECORDING_ENCODER_INDENT,
  RECORDING_ENCODER_LIST_WIDTH, type OriginalWindowDraft } from "./originalSettingsPage";
import { OriginalScrollPopupList, originalScrollPopupBox } from "./OriginalScrollPopupList";
import { useRecordingEncoders } from "./useRecordingEncoders";
import { useOriginalUiSound } from "./OriginalUiSound";

export interface GarupaEditorSettingsModalProps {
  open: boolean;
  onClose: () => void;
  optionSettings: EditorOptionSettings;
  onApplyOptionSettings: (settings: EditorOptionSettings) => Promise<boolean | void> | boolean | void;
  windowPresetId: string;
  playbackWindowPresetId: string;
  windowPresets: readonly WindowPreset[];
  onWindowPresetIdChange: (presetId: string) => void;
  onPlaybackWindowPresetIdChange: (presetId: string) => void;
  onApplyWindowPreset: (presetId: string) => void;
  onSettingsError?: (message: string, unreachable?: boolean) => void;
}

interface GarupaSettingsDraft extends OriginalWindowDraft {
  recordingEncoder: VideoEncoderKind;
  masterVolumePercent: number;
}

const shellSource = new OriginalPrefabModel(ORIGINAL_PREFABS.rhythmgamesettingdialog!);
const systemSource = new OriginalPrefabModel(ORIGINAL_PREFABS.systemtabpage!);
const windowPageSource = new OriginalPrefabModel(ORIGINAL_PREFABS.livesettingstabpage!);
const windowContentId = windowPageSource.nodeAt("Contents/ScrollView/Contents").id;

const scrollPanel = systemSource.componentAt(systemSource.nodeAt("Contents/ScrollView").id, "UIPanel")!;
const scrollBarNode = systemSource.nodeAt("Contents/ScrollBar");
const scrollBarBg = systemSource.componentAt(systemSource.nodeAt("Contents/ScrollBar/Background").id, "UISprite")!;
// Reclaim the vertical room vacated by hiding Pages/SwitchTab while keeping the 18-unit margin below Header.
const CLIP_EXPAND = 54;
const CLIP_CENTER_Y = (scrollPanel.data.mClipRange.y as number) + CLIP_EXPAND / 2;
const CLIP_HEIGHT = (scrollPanel.data.mClipRange.w as number) + CLIP_EXPAND;
const CLIP_TOP_Y = CLIP_CENTER_Y + CLIP_HEIGHT / 2;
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

const FIRST_SECTION_Y = systemSource.nodeAt("Contents/ScrollView/Contents/SystemVolumeRow").position.y + CLIP_EXPAND;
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
// Measure visible sprites for NoteSize/HiSpeed so valueText's invisible box padding does not inflate the gap above 录制.
const WINDOW_SECTION_BELOW_Y = -measureBoundsRelY(
  windowPageSource,
  "Contents/ScrollView/Contents/RhythmIcon",
  (path, kind) => kind === "UISprite" && /\/(OptionPageCaption|HiSpeed|NoteSize)(\/|$)/.test(path),
).min;
// Keep the 62-unit bar-to-control pitch used when 录制 / 编码器 sat on 系统设置 (58c9fd2).
const RECORDING_LABEL_Y = systemSource.nodeAt("Contents/ScrollView/Contents/Row_System/ScreenOrientation").position.y;
const RECORDING_ENCODER_ROW_GAP = 62;
const RECORDING_ENCODER_Y = RECORDING_LABEL_Y - RECORDING_ENCODER_ROW_GAP;
const RECORDING_ENCODER_BOX = originalScrollPopupBox(RECORDING_ENCODER_LIST_WIDTH);
const RECORDING_SECTION_BELOW_Y = -(RECORDING_ENCODER_Y - RECORDING_ENCODER_BOX.height / 2);
// Include BGMVolume/value label bounds so the bottom readout never clips against the scroll edge.
const VOLUME_SECTION_BELOW_Y = -measureBoundsRelY(
  systemSource,
  "Contents/ScrollView/Contents/SystemVolumeRow",
  path => !path.includes("/ROW2") && !path.includes("/ROW3"),
).min;
const BOTTOM_PADDING = scrollPanel.data.mClipSoftness.y as number;

const windowDefaults = { window: DEFAULT_WINDOW_PRESET_ID, playbackWindow: DEFAULT_PLAYBACK_WINDOW_PRESET_ID };
const fromProps = (props: GarupaEditorSettingsModalProps): GarupaSettingsDraft => ({
  window: props.windowPresetId,
  playbackWindow: props.playbackWindowPresetId,
  recordingEncoder: props.optionSettings.simulatorSettings.recordingEncoder,
  masterVolumePercent: props.optionSettings.simulatorSettings.masterVolumePercent,
});

const pageOrigin = shellSource.transform(shellSource.nodeAt("Pages/PageRoot").id);
const shellHiddenNodes: Record<number, { active: boolean }> = {
  [shellSource.nodeAt("Pages/SwitchTab").id]: { active: false },
  [shellSource.nodeAt("etc").id]: { active: false },
};

/**
 * GarupaEditor 设置: dedicated page reusing the original settings dialog shell and controls for editor-specific
 * preferences (window size on desktop, recording encoder, and master volume).
 */
export function GarupaEditorSettingsModal(props: GarupaEditorSettingsModalProps) {
  const [draft, setDraft] = useState(() => fromProps(props));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const scrollState = useRef({ value: 0 });
  const current = useRef(props);
  current.current = props;
  const sound = useOriginalUiSound();
  const desktop = isDesktopRuntime();
  const recordingEncoders = useRecordingEncoders();
  const hasRecording = recordingEncoders !== null;

  useLayoutEffect(() => {
    if (props.open) {
      scrollState.current.value = 0;
      setDraft(fromProps(current.current));
    }
  }, [props.open]);

  useLayoutEffect(() => {
    sound?.previewMasterVolume(props.open ? draft.masterVolumePercent : null);
    return () => sound?.previewMasterVolume(null);
  }, [sound, props.open, draft.masterVolumePercent]);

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

  const windowSection = useMemo(() => {
    if (layout.windowY === null) return undefined;
    return buildOriginalWindowSection(
      { window: draft.window, playbackWindow: draft.playbackWindow },
      change => setDraft(old => ({ ...old, ...change({ window: old.window, playbackWindow: old.playbackWindow }) })),
      props.windowPresets,
      windowDefaults,
      layout.windowY,
    );
  }, [draft.window, draft.playbackWindow, props.windowPresets, layout.windowY]);

  const page = useMemo(() => {
    const nodes: NonNullable<OriginalOverrides["nodes"]> extends Readonly<infer T> ? T : never = {};
    const components: Record<number, OriginalData> = {};
    const sliders: Record<number, OriginalSliderBinding> = {};
    const buttons: Record<number, OriginalButtonBinding | undefined> = {};
    const hideChildren = (path: string, names: readonly string[]) => {
      for (const name of names) nodes[systemSource.nodeAt(`${path}/${name}`).id] = { active: false };
    };
    const place = (path: string, y: number, x?: number) => {
      const node = systemSource.nodeAt(path);
      nodes[node.id] = { ...nodes[node.id], y, ...(x === undefined ? {} : { x }) };
    };

    components[scrollPanel.id] = {
      mClipRange: { ...scrollPanel.data.mClipRange, y: CLIP_CENTER_Y, w: CLIP_HEIGHT },
    };
    nodes[scrollBarNode.id] = { y: scrollBarNode.position.y + CLIP_EXPAND };
    components[scrollBarBg.id] = { mHeight: (scrollBarBg.data.mHeight as number) + CLIP_EXPAND };

    hideChildren("Contents/ScrollView/Contents", [
      "Row_Download",
      "UnderMultiPlayMVDownloadCaution",
      ...(layout.recordingY === null ? ["Row_System"] : []),
    ]);
    hideChildren("Contents/ScrollView/Contents/SystemVolumeRow", ["ROW2", "ROW3"]);

    const textures: Record<number, React.ReactNode> = {};
    if (layout.recordingY !== null && recordingEncoders !== null) {
      const system = "Contents/ScrollView/Contents/Row_System";
      place(system, layout.recordingY);
      hideChildren(system, [
        "BatteryCaution", "LifeBoostCheck", "Description", "EnableInteractionTalkCostumeDialog",
        "AutoSelectMusicNotification", "EnableInteractionTalkCostumeDialogDescription", "ShowHiSpeedDialogCheck",
        "AutoSelectDescription", "HiSpeedDescription",
      ]);
      hideChildren(`${system}/ScreenOrientation`, ["Body"]);
      hideChildren(`${system}/RecommendStory`, ["Body"]);
      hideChildren(`${system}/RecommendStory/SubTitle/base`, ["label"]);
      components[433] = { mText: "录制" };
      components[443] = { mText: "编码器" };
      components[418] = { mWidth: RECORDING_ENCODER_BAR_WIDTH };
      place(`${system}/RecommendStory`, RECORDING_ENCODER_Y, -476 + RECORDING_ENCODER_INDENT);
      components[RECORDING_ENCODER_HOST] = { mWidth: RECORDING_ENCODER_BOX.width, mHeight: RECORDING_ENCODER_BOX.height };
      const chosen = effectiveRecordingEncoder(draft.recordingEncoder, recordingEncoders);
      const options = recordingEncoders.length > 0
        ? recordingEncoders.map(item => ({ key: item.kind, label: item.label }))
        : [{ key: "none", label: "无可用编码器" }];
      const choose = (key: string) => {
        if (key !== "hardware" && key !== "software") return;
        setDraft(old => ({ ...old, recordingEncoder: key }));
      };
      textures[RECORDING_ENCODER_HOST] = (
        <div style={{ pointerEvents: "auto", width: "100%", height: "100%" }}>
          <OriginalScrollPopupList label="编码器" width={RECORDING_ENCODER_LIST_WIDTH} options={options} oneLine
            value={chosen ?? "none"} onChange={choose} />
        </div>
      );
    }

    place("Contents/ScrollView/Contents/SystemVolumeRow", layout.volumeY);
    components[389] = { mText: "音量" };
    components[380] = { mText: "总音量" };
    sliders[438] = {
      value: draft.masterVolumePercent,
      label: "总音量",
      onChange: percent => {
        const next = Math.min(100, Math.max(0, Math.fround(percent / 100) * 100));
        setDraft(old => ({ ...old, masterVolumePercent: next }));
      },
    };
    components[394] = { mText: originalSoundVolumeLabel(draft.masterVolumePercent) };
    buttons[360] = { action: () => setDraft(old => ({ ...old, masterVolumePercent: 100 })) };

    const model = new OriginalPrefabModel(systemSource.prefab, { components, nodes });
    const bindings: OriginalViewBindings = { buttons, sliders, textures };
    return { model, bindings };
  }, [draft.masterVolumePercent, draft.recordingEncoder, layout.recordingY, layout.volumeY, recordingEncoders]);

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const finish = startOperation("settings.garupa-apply");
    try {
      const nextOptions: EditorOptionSettings = {
        ...props.optionSettings,
        simulatorSettings: {
          ...props.optionSettings.simulatorSettings,
          masterVolumePercent: draft.masterVolumePercent,
          recordingEncoder: draft.recordingEncoder,
        },
      };
      const accepted = await props.onApplyOptionSettings(nextOptions);
      if (accepted === false) { finish("Settings application rejected"); return; }
      if (desktop) {
        props.onPlaybackWindowPresetIdChange(draft.playbackWindow);
        if (draft.window !== props.windowPresetId) {
          props.onWindowPresetIdChange(draft.window);
          props.onApplyWindowPreset(draft.window);
        }
      }
      finish();
      props.onClose();
    } catch (error) {
      finish(error);
      appLog("error", "settings.garupa-apply-failed", { error });
      props.onSettingsError?.(userFacingReason(error) ?? "", isNetworkUnreachable(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const shellModel = useMemo(() => new OriginalPrefabModel(shellSource.prefab, {
    nodes: shellHiddenNodes,
    components: { 101: { mText: "GarupaEditor 设置" } },
  }), []);
  const shellBindings: OriginalViewBindings = {
    buttons: { 127: { action: () => void save(), label: shellSource.text(shellSource.components.get(124)!) } },
  };

  return (
    <OriginalAuthoredDialog open={props.open} model={shellModel} bindings={shellBindings}
      motion="slide-left" busy={saving} onClose={() => void save()}>
      {props.open && (
        <div className="original-prefab-origin" style={{ left: pageOrigin.x, top: -pageOrigin.y }}>
          <OriginalPageViewport model={page.model} bindings={page.bindings} scrollState={scrollState.current}
            layout={{ scroll: "Contents/ScrollView", content: "Contents/ScrollView/Contents", bar: "Contents/ScrollBar",
              contentHeight: layout.contentHeight }}>
            {windowSection?.map((overlay, index) => (
              <OriginalPrefabView key={index} model={overlay.model} root={windowContentId} bindings={overlay.bindings} />
            ))}
          </OriginalPageViewport>
        </div>
      )}
    </OriginalAuthoredDialog>
  );
}
