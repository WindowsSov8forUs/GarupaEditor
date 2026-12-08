import { originalSoundVolumeLabel } from "./originalSettingsValues";
import guideProfile from "../data/originalSettingsGuides.json";
import type { OriginalSettingsGuideKey } from "./OriginalSettingsGuide";
import { ORIGINAL_SUDDEN_DEFAULT, ORIGINAL_SUDDEN_MIN, ORIGINAL_SUDDEN_MAX,
  ORIGINAL_SUDDEN_STEP, ORIGINAL_SUDDEN_SMALL_STEP } from "../simulator/public/settings";
import { LONG_NOTE_LINE_BRIGHTNESS_MIN, LONG_NOTE_LINE_BRIGHTNESS_MAX, LONG_NOTE_LINE_BRIGHTNESS_DEFAULT,
  LIGHT_MODE_BRIGHTNESS_MIN, LIGHT_MODE_BRIGHTNESS_MAX, LIGHT_MODE_BRIGHTNESS_DEFAULT,
  resolveOriginalPreviewSkin } from "../simulator/public/settings";
import type { EditorOptionSettings } from "../chartCore";
import skinSelection from "../data/originalSkinSelection.json";
import fieldSkinLogos from "../data/originalFieldSkinLogos.json";
import fieldSkinSelection from "../data/originalFieldSkinSelection.json";
import runtime from "../data/originalSettingsRuntime.json";
import radioLayout from "../data/originalSettingsRadioLayout.json";
import type { SimulatorMenuSettings } from "../app/simulator/menuSettings";
import { OriginalPrefabModel, ORIGINAL_PREFABS, originalRef, type OriginalData, type OriginalOverrides } from "./originalPrefabModel";
import type { OriginalButtonBinding, OriginalRadioBinding, OriginalSliderBinding, OriginalViewBindings } from "./OriginalPrefabView";
import { ORIGINAL_SCROLL_POPUP_WIDTH, originalScrollPopupBox } from "./OriginalScrollPopupList";

/**
 * The 录制 section on the 系统设置 page holds the encoder list: it is drawn in place of the おすすめストーリー紹介 title
 * bar's sprite (this id), under the 画面固定 bar renamed 编码器, the list's row lined up with the bar's ends.
 */
export const RECORDING_ENCODER_HOST = 453;
const RECORDING_ENCODER_BAR_WIDTH = 920, RECORDING_ENCODER_INDENT = 24;
/** The list's own width such that its row spans the bar from the indent to the bar's right end. */
export const RECORDING_ENCODER_LIST_WIDTH = RECORDING_ENCODER_BAR_WIDTH - RECORDING_ENCODER_INDENT
  - (originalScrollPopupBox().width - ORIGINAL_SCROLL_POPUP_WIDTH);

export interface OriginalSettingsDraft {
  options: EditorOptionSettings; fps: number; mv: boolean; alpha: number; combo: boolean;
  /** Editor and simulator window preset ids (desktop only). */
  window: string; playbackWindow: string;
}
export interface OriginalWindowPreset { id: string; width: number; height: number }
export const ORIGINAL_SETTINGS_PAGES = ["livesettingstabpage", "liveeffectvolumetabpage", "liveskintabpage", "systemtabpage"] as const;
type PageUpdate = (change: (previous: OriginalSettingsDraft) => OriginalSettingsDraft) => void;

export function buildOriginalSettingsPage(page: number, draft: OriginalSettingsDraft, update: PageUpdate,
  openGuide?: (key: OriginalSettingsGuideKey) => void, openRhythmAdjust?: () => void, recordingSection = false) {
  const source = new OriginalPrefabModel(ORIGINAL_PREFABS[ORIGINAL_SETTINGS_PAGES[page]!]!);
  const components: Record<number, OriginalData> = {};
  const nodes: NonNullable<OriginalOverrides["nodes"]> extends Readonly<infer T> ? T : never = {};
  const buttons: Record<number, OriginalButtonBinding | undefined> = {};
  const radios: Record<number, OriginalRadioBinding | undefined> = {};
  const sliders: Record<number, OriginalSliderBinding> = {};
  const checkboxes: NonNullable<OriginalViewBindings["checkboxes"]> extends Readonly<infer T> ? T : never = {};
  const hideChildren = (path: string, names: readonly string[]) => {
    // Hide identified unavailable features only; their siblings may be titles,
    // descriptions or resource presenters required by the retained controls.
    for (const name of names) nodes[source.nodeAt(`${path}/${name}`).id] = { active: false };
  };
  const place = (path: string, y: number, x?: number) => {
    const node = source.nodeAt(path);
    nodes[node.id] = { ...nodes[node.id], y, ...(x === undefined ? {} : { x }) };
  };
  const option = <K extends keyof EditorOptionSettings>(key: K, value: EditorOptionSettings[K]) =>
    update(old => ({ ...old, options: { ...old.options, [key]: value } }));
  const native = <K extends keyof SimulatorMenuSettings>(key: K, value: SimulatorMenuSettings[K]) =>
    update(old => ({ ...old, options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings, [key]: value } } }));
  const wrap = (value: number, minimum: number, maximum: number) => value > maximum ? minimum : value < minimum ? maximum : value;
  const number = (id: number, value: number, minimum: number, maximum: number, step: number, changed: (value: number) => void,
    display: (value: number) => string, defaultValue?: number) => {
    const controller = source.components.get(id)!;
    const label = originalRef(controller.data.label ?? controller.data.valueLabel);
    components[label] = { mText: display(value) };
    for (const button of source.components.values()) {
      if (button.kind !== "StarUIButton") continue;
      const delegates = (button.data.onClick ?? []) as OriginalData[];
      const method = delegates.find(item => originalRef(item.mTarget) === id)?.mMethodName as string | undefined;
      const direction = button.id === originalRef(controller.data.plusButton) || method?.includes("UpButton") ? 1
        : button.id === originalRef(controller.data.minusButton) || method?.includes("DownButton") ? -1 : 0;
      if (direction) {
        const amount = id === 604 ? method?.includes("Super") ? 0.5 : method?.includes("Small") ? 0.01 : 0.1
          : id === 614 && method?.includes("Small") ? ORIGINAL_SUDDEN_SMALL_STEP : step;
        buttons[button.id] = { action: () => {
          const sum = Math.fround(Math.fround(value) + Math.fround(direction * amount));
          const next = controller.kind === "LiveSettingsHiSpeed"
            ? sum > maximum + runtime.speedUpperTolerance.value ? minimum
              : sum < runtime.speedLowerThreshold.value ? maximum : Number(sum.toFixed(2))
            : wrap(Math.round(sum), minimum, maximum);
          changed(next);
        } };
      } else if (method === "OnPressDefaultButton" && defaultValue !== undefined) {
        buttons[button.id] = { action: () => changed(defaultValue) };
      }
    }
  };
  const radio = (controllerId: number, index: number, onChange: (index: number) => void) => {
    const controller = source.components.get(controllerId)!;
    radios[originalRef(controller.data.radioButtonManager)] = { index, onChange };
  };
  const boolean = (controllerId: number, value: boolean, onChange: (value: boolean) => void) =>
    radio(controllerId, value ? 0 : 1, index => onChange(index === 0));
  const volume = (id: number, value: number, changed: (value: number) => void, minimum = 0) => {
    const controller = source.components.get(id)!;
    const title = [...source.components.values()].find(item => item.kind === "UILabel" &&
      source.isWithin(item.node, controller.node) && source.nodes.get(item.node)?.path.endsWith("/bg/text"));
    sliders[originalRef(controller.data.slider)] = { value, onChange: percent => changed(Math.fround(Math.max(minimum / 100, percent / 100)) * 100), label: title ? source.text(title) : "" };
    components[originalRef(controller.data.valueLabel)] = { mText: originalSoundVolumeLabel(value) };
    buttons[originalRef(controller.data.defaultButton)] = { action: () => changed(70) };
  };
  if (page === 0) {
    if (openRhythmAdjust) buttons[465] = { action: openRhythmAdjust };
    if (openGuide) for (const guide of guideProfile.routes)
      buttons[guide.buttonId] = { action: () => openGuide(guide.key as OriginalSettingsGuideKey) };
    number(604, draft.options.rhythmNoteSpeed, 1, 12, 0.1, value => option("rhythmNoteSpeed", value), value => value.toFixed(2), 5);
    number(569, draft.options.rhythmNoteSizePercent, 10, 200, 10, value => option("rhythmNoteSizePercent", value), value => `${value}%`, 100);
    number(547, draft.options.simulatorSettings.judgementAdjustValue, -30, 30, 1,
      value => native("judgementAdjustValue", value), String);
    number(439, draft.options.simulatorSettings.judgementAdjustValueB, -5, 5, 1,
      value => native("judgementAdjustValueB", value), String);
    number(614, draft.options.simulatorSettings.suddenRate, ORIGINAL_SUDDEN_MIN, ORIGINAL_SUDDEN_MAX,
      ORIGINAL_SUDDEN_STEP, value => native("suddenRate", value), value => `${value}%`, ORIGINAL_SUDDEN_DEFAULT);
    checkboxes[519] = { checked: draft.options.simulatorSettings.suddenLane, onChange: value => native("suddenLane", value) };
    const comboPosition = draft.options.simulatorSettings.displayComboPosition;
    boolean(453, !draft.options.simulatorSettings.hideCombo, value => native("hideCombo", !value));
    radio(492, comboPosition < 3 ? 0 : 1, index => native("displayComboPosition", index * 3 + comboPosition % 3));
    radio(636, comboPosition % 3, index => native("displayComboPosition", (comboPosition < 3 ? 0 : 3) + index));
    if (draft.options.simulatorSettings.hideCombo) {
      radios[541] = { ...radios[541]!, disabled: true };
      radios[456] = { ...radios[456]!, disabled: true };
    }
    boolean(473, draft.options.simultaneousLineEnabled, value => option("simultaneousLineEnabled", value));
    boolean(508, draft.options.colorAssistEnabled, value => option("colorAssistEnabled", value));
    boolean(573, draft.options.mirrorEnabled, value => option("mirrorEnabled", value));
    boolean(458, draft.options.clickEffectEnabled, value => option("clickEffectEnabled", value));
    number(596, draft.options.longLineBrightnessPercent, LONG_NOTE_LINE_BRIGHTNESS_MIN, LONG_NOTE_LINE_BRIGHTNESS_MAX, 10,
      value => option("longLineBrightnessPercent", value), value => `${value}%`, LONG_NOTE_LINE_BRIGHTNESS_DEFAULT);
  } else if (page === 1) {
    const root = "Contents/ScrollView/Contents";
    // Expose implemented settings, not disabled controls for absent game systems.
    hideChildren(root, ["LiveVibration", "MemberIllustCutin", "3DLive"]);
    hideChildren(`${root}/LiveMode`, ["Cutin3DMode", "ResolutionType", "Cutin3DModeDescription", "LowLatencySoundMode"]);
    hideChildren(`${root}/LiveMode/Grid`, ["LowLatencySoundModeDescription", "ResolutionTypeDescription"]);
    hideChildren(`${root}/LiveEffect`, ["LightFever", "LightMode", "DisplaySkillWindow", "DisplaySkillEffect", "DisplayStageEffect"]);
    hideChildren(`${root}/LiveEffect/DisplayAllPerfectStatus`, ["MedleyComboStatusCheckBox"]);
    // Description is the server MV-download retention notice, not playback help.
    hideChildren(`${root}/MV`, ["MVLiveModeQuality", "HoldMVData", "Description"]);
    hideChildren(`${root}/LiveSoundVolume`, ["VoiceSlider"]);
    // The custom background is shown as the Light mode card background; there
    // is no deck to choose the card from (leader / random).
    hideChildren(`${root}/LightMode`, ["LightModeIllust", "Description"]);
    // Keep the authored controls and columns, closing the removed rows/sections. 動作モード keeps its authored
    // place; each row below it is the authored pitch between two plain rows (ResolutionType to HighFrequencyMode).
    const row = 123;
    // The FPS note keeps its first line only: the second (fixed 60 FPS under the MV and 3D modes) does not hold in
    // the editor, which has no 3D mode and plays an MV at the chosen rate. The section below moves up by that line.
    const fpsNote = source.components.get(701)!, noteLine = 25;
    components[fpsNote.id] = { mText: source.text(fpsNote).split("\n")[0] };
    place(`${root}/LiveMode/HighFrequencyMode`, -50 - row);
    place(`${root}/LiveMode/Grid`, -158 - row);
    place(`${root}/LiveMode/Grid/HighFrequencyModeDescription`, 0);
    // Each one-row section below is followed by the next at the authored LiveEffect → MV pitch (its row, then 127).
    const section = 127;
    const liveEffectY = -363 - row + noteLine, mvY = liveEffectY - 50 - section, lightY = mvY - 49 - section;
    place(`${root}/LiveEffect`, liveEffectY);
    for (const name of ["DisplayFastSlow", "DisplayAllPerfectStatus"])
      place(`${root}/LiveEffect/${name}`, -50);
    place(`${root}/MV`, mvY);
    place(`${root}/MV/MVBrightness`, -49, -156);
    // Light mode keeps the original order after MV.
    place(`${root}/LightMode`, lightY);
    place(`${root}/LightMode/LightModeBrightness`, -50);
    place(`${root}/LiveSoundVolume`, lightY - 50 - section);
    // 動作モード shares its row with the hidden 3Dカットインモード (left): it moves to the row's start, its bar keeping its
    // right end at the page edge and its choices lined up with the FPS row's.
    const graphicsBar = source.componentAt(source.nodeAt(`${root}/LiveMode/GraphicsMode/SubTitle/base`).id, "UISprite")!;
    const graphicsBarX = source.nodeAt(`${root}/LiveMode/GraphicsMode/SubTitle/base`).position.x;
    const rowStartX = source.nodeAt(`${root}/LiveMode/HighFrequencyMode/SubTitle/base`).position.x;
    place(`${root}/LiveMode/GraphicsMode/SubTitle/base`, 0, rowStartX);
    components[graphicsBar.id] = { mWidth: graphicsBar.data.mWidth + graphicsBarX - rowStartX };
    place(`${root}/LiveMode/GraphicsMode/Body`, source.nodeAt(`${root}/LiveMode/GraphicsMode/Body`).position.y,
      source.nodeAt(`${root}/LiveMode/HighFrequencyMode/Body`).position.x);
    // 動作モード without its Live2D choice (the editor has no Live2D mode): 通常 and 軽量 take the first two places.
    const graphicsManager = originalRef(source.components.get(790)!.data.radioButtonManager);
    components[graphicsManager] = { radioButtonNameList: ["dialog_liveSettings_InGameModeNormal", "dialog_liveSettings_InGameModeLight"] };
    radio(790, draft.options.simulatorSettings.lightGraphicsMode ? 1 : 0, index => native("lightGraphicsMode", index === 1));
    radio(598, draft.fps === 120 ? 0 : 1, index => update(old => ({ ...old, fps: index === 0 ? 120 : 60 })));
    boolean(676, !draft.options.simulatorSettings.hideFastSlow, value => native("hideFastSlow", !value));
    boolean(863, draft.combo, value => update(old => ({ ...old, combo: value })));
    // The editor selects its supplied MV rather than a server-side movie quality.
    const mvMode = source.components.get(602)!;
    components[601] = { mText: source.components.get(732)!.data.mText };
    components[originalRef(mvMode.data.radioButtonManager)] = { radioButtonNameList: ["word_on", "word_off"] };
    boolean(602, draft.mv, value => update(old => ({ ...old, mv: value })));
    number(657, draft.alpha, 30, 100, 10, value => update(old => ({ ...old, alpha: value })), value => `${value}%`);
    number(757, draft.options.simulatorSettings.lightModeBrightness, LIGHT_MODE_BRIGHTNESS_MIN, LIGHT_MODE_BRIGHTNESS_MAX, 10,
      value => native("lightModeBrightness", value), value => `${value}%`, LIGHT_MODE_BRIGHTNESS_DEFAULT);
    volume(825, draft.options.simulatorSettings.musicVolumePercent, value => native("musicVolumePercent", value), 0.01);
    volume(684, draft.options.noteSeVolumePercent, value => option("noteSeVolumePercent", value));
  } else if (page === 2) {
    // LiveSkinSettings.initSpecialSkinRow: insert the authored row and move the
    // ordinary choices to the source next-row position (-615).
    place("Contents/ScrollView/Contents/MovableContents", -615);
    nodes[source.nodeAt("Contents/ScrollView/Contents/MovableContents/ROW3/IsFixecBG").id] = { active: false };
    const settings = draft.options.simulatorSettings.skin;
    const skin = (key: keyof typeof settings, value: number | boolean) => update(old => ({ ...old,
      options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings,
        skin: { ...old.options.simulatorSettings.skin, [key]: value } } } }));
    for (const [controllerId, key, rows] of [
      [288, "noteSkin", skinSelection.note], [302, "directionalFlick", skinSelection.directional],
    ] as const) {
      const controller = source.components.get(controllerId)!;
      const managerId = originalRef(controller.data.radioButtonManager);
      const manager = source.components.get(managerId)!;
      components[managerId] = { radioButtonNameList: rows.map(row => row.label), RawNameFlag: 1 };
      radios[managerId] = { index: rows.findIndex(row => row.setting === settings[key]),
        labelWidth: 160, labelHeight: 100, onChange: index => skin(key, rows[index]!.setting) };
      const next = source.prefab.nodes.find(item => item.transformId === originalRef(controller.data.nextContentsPos))!;
      const start = source.prefab.nodes.find(item => item.transformId === originalRef(manager.data.startPosTransform))!;
      const own = source.nodes.get(controller.node)!;
      const ownY = nodes[own.id]?.y ?? own.position.y;
      const nextY = ownY + start.position.y - (rows.length + 1) * manager.data.heightMargin;
      nodes[next.id] = { ...nodes[next.id], x: 0, y: nextY };
    }
    // LiveSkinSettings.Init sorts MasterSkinLane by seq; the numeric control
    // owns a list position, while OptionData and resource consumers own ID - 1.
    const fieldIndex = fieldSkinSelection.rows.findIndex(row => row.setting === settings.fieldSkin);
    number(278, fieldIndex, 0, fieldSkinSelection.rows.length - 1, 1,
      index => skin("fieldSkin", fieldSkinSelection.rows[index]!.setting), index => String(index + 1));
    number(232, settings.tapEffect, 0, 4, 1, value => skin("tapEffect", value), value => String(value + 1));
    number(292, settings.judgeSE, 0, 3, 1, value => skin("judgeSE", value), value => String(value + 1));
    // OptionData.IsDirectionalFlickEffectNormal is true for stored value 0 (normal), not 1 (light).
    boolean(263, settings.directionalFlickEffect === 0, value => skin("directionalFlickEffect", value ? 0 : 1));
    buttons[313] = { action: () => native("skin", { ...settings, noteSkin: 0, fieldSkin: 0, tapEffect: 0,
      judgeSE: 0, directionalFlick: 0, directionalFlickEffect: 0, isFixedBG: false, special: { kind: "none" } }) };
    // Reverse 63f4fdf1: SetActiveUnownedObject targets these serialized references,
    // not guessed node names. Editor-provided ordinary skins have no account ownership gate.
    const fieldSkin = source.components.get(278)!;
    for (const field of ["textCover", "lockIcon", "exMissionCaption"]) {
      const id = originalRef(fieldSkin.data[field]);
      const node = source.nodes.get(id) ?? source.prefab.nodes.find(item => item.transformId === id)
        ?? source.nodes.get(source.components.get(id)?.node ?? -1);
      if (node) nodes[node.id] = { active: false };
    }
    // LiveSettingsFieldSkin.SetBandLogoObject -> setValueDisplay: logo and
    // numeric label are mutually exclusive, independently of ownership.
    const hasBandLogo = fieldSkinLogos.rows.some(row => row.setting === settings.fieldSkin);
    const logoLoader = source.components.get(originalRef(fieldSkin.data.bandLogoLoader))!;
    nodes[logoLoader.node] = { active: hasBandLogo };
    nodes[source.components.get(originalRef(fieldSkin.data.valueLabel))!.node] = { active: !hasBandLogo };
    const recipe = resolveOriginalPreviewSkin(settings);
    // Applied special components own their output. Ordinary values remain stored
    // and become editable again when that component is switched off.
    for (const [controllerId, route] of [[288, recipe.note.route], [302, recipe.directional.route],
      [278, recipe.field.route], [232, recipe.tapEffect.route], [292, recipe.tapSE.route]] as const) {
      if (route !== "special") continue;
      const controller = source.components.get(controllerId)!;
      const manager = originalRef(controller.data.radioButtonManager);
      if (manager && radios[manager]) radios[manager] = { ...radios[manager]!, disabled: true };
      for (const button of source.components.values()) {
        if (button.kind === "StarUIButton" && source.isWithin(button.node, controller.node) && buttons[button.id])
          buttons[button.id] = { ...buttons[button.id], disabled: true };
      }
    }
  }
  if (page === 3) {
    hideChildren("Contents/ScrollView/Contents", ["Row_Download", "UnderMultiPlayMVDownloadCaution",
      ...recordingSection ? [] : ["Row_System"]]);
    hideChildren("Contents/ScrollView/Contents/SystemVolumeRow", ["ROW3"]);
    // 录制: the original's システム row, moved up by the hidden ボイス row (its pitch from the SE row), keeping its caption
    // and one item: 画面固定's title bar as 编码器, widened to the volume rows' bars, and the encoder list under it.
    const system = "Contents/ScrollView/Contents/Row_System";
    place(system, -600 + (368 - 211));
    hideChildren(system, ["BatteryCaution", "LifeBoostCheck", "Description", "EnableInteractionTalkCostumeDialog",
      "AutoSelectMusicNotification", "EnableInteractionTalkCostumeDialogDescription", "ShowHiSpeedDialogCheck",
      "AutoSelectDescription", "HiSpeedDescription"]);
    hideChildren(`${system}/ScreenOrientation`, ["Body"]);
    hideChildren(`${system}/RecommendStory`, ["Body"]);
    hideChildren(`${system}/RecommendStory/SubTitle/base`, ["label"]);
    components[433] = { mText: "录制" };
    components[443] = { mText: "编码器" };
    components[418] = { mWidth: RECORDING_ENCODER_BAR_WIDTH };
    const box = originalScrollPopupBox(RECORDING_ENCODER_LIST_WIDTH);
    // The list's row sits under the bar with the volume rows' bar-to-control gap, its left end on the Body's indent
    // (the host is left-middle pivoted).
    place(`${system}/RecommendStory`, -51 - 62, -476 + RECORDING_ENCODER_INDENT);
    components[RECORDING_ENCODER_HOST] = { mWidth: box.width, mHeight: box.height };
    volume(345, draft.options.simulatorSettings.systemBgmVolumePercent,
      value => native("systemBgmVolumePercent", value), 0.01);
    volume(477, draft.options.simulatorSettings.systemSeVolumePercent,
      value => native("systemSeVolumePercent", value));
  }
  const model = new OriginalPrefabModel(source.prefab, { components, nodes });
  // OptionRadioButtonBase.Init overrides the raw radio prefab before page-specific setters.
  // Apply it even to disabled controls; capability and presentation are separate.
  const pageLayouts = (radioLayout.pageOverrides as Record<string, Record<string, {
    labelWidth?: number; labelHeight?: number;
  }>>)[ORIGINAL_SETTINGS_PAGES[page]!];
  for (const controller of source.components.values()) {
    if (!model.isActive(controller.node)) continue;
    const manager = originalRef(controller.data.radioButtonManager);
    if (!manager) continue;
    const defaults = radioLayout.optionRadio;
    const size = controller.kind === "LiveCoreSettingsGraphicsMode" ? defaults.graphicsModeLabelSize : defaults.labelWidth;
    const pageLayout = pageLayouts?.[String(controller.id)];
    radios[manager] = { index: -1, ...radios[manager], labelWidth: size, labelHeight: size,
      fontSize: defaults.fontSize, maxLineCount: defaults.maxLineCount, labelOffset: defaults.labelOffset,
      // Base Init changes maxLineCount 0 -> 1, growing the label to its natural
      // size. Subsequent page setters replace only the dimensions they specify.
      labelNaturalSize: { width: pageLayout?.labelWidth === undefined, height: pageLayout?.labelHeight === undefined },
      ...pageLayout };
  }
  const bindings: OriginalViewBindings = { buttons, radios, sliders, checkboxes };
  return { model, bindings };
}

/**
 * The desktop editor's 窗口 section on the 演出设定 page. Each row is the page's own
 * rhythm-icon caption and size stepper, placed below the combo section with the
 * authored section gap and row pitch; the stepper wraps like the page's numbers.
 */
export function buildOriginalWindowSection(draft: OriginalSettingsDraft, update: PageUpdate,
  presets: readonly OriginalWindowPreset[], defaults: { window: string; playbackWindow: string }) {
  const source = new OriginalPrefabModel(ORIGINAL_PREFABS.livesettingstabpage!);
  const root = "Contents/ScrollView/Contents";
  const rhythm = source.nodeAt(`${root}/RhythmIcon`), combo = source.nodeAt(`${root}/Combo`);
  const rhythmLast = source.nodeAt(`${root}/RhythmIcon/VisibleTapLaneEffect`);
  const comboLast = source.nodeAt(`${root}/Combo/ComboHorizontalPosition`);
  const sectionY = combo.position.y + comboLast.position.y
    - (rhythm.position.y + rhythmLast.position.y - combo.position.y);
  const rowYs = [source.nodeAt(`${root}/RhythmIcon/HiSpeed`).position.y, source.nodeAt(`${root}/RhythmIcon/NoteSize`).position.y];
  const stepper = source.components.get(569)!;
  const caption = source.nodeAt(`${root}/RhythmIcon/OptionPageCaption`);
  const row = stepper.node;
  const [minus, plus, reset] = (stepper.data.buttonArray as OriginalData[]).map(originalRef);
  const valueLabel = source.components.get(originalRef(stepper.data.label))!;
  const valueBox = source.componentAt(source.nodes.get(valueLabel.node)!.parent!, "UISprite")!;
  const title = [...source.components.values()].find(item => item.kind === "UILabel" &&
    source.isWithin(item.node, row) && source.nodes.get(item.node)?.path.endsWith("/SubTitle/base/label"))!;
  const captionLabel = [...source.components.values()].find(item => item.kind === "UILabel" && source.isWithin(item.node, caption.id))!;
  const rows = [
    { key: "window" as const, label: "分辨率" },
    { key: "playbackWindow" as const, label: "模拟器分辨率" },
  ];
  return rows.map(({ key, label }, index) => {
    const nodes: Record<number, { active?: boolean; x?: number; y?: number }> = { [combo.id]: { active: false }, [rhythm.id]: { y: sectionY } };
    for (const child of source.nodes.values()) {
      if (child.parent === rhythm.id && child.id !== row && !(index === 0 && child.id === caption.id)) nodes[child.id] = { active: false };
    }
    nodes[row] = { y: rowYs[index]! };
    const current = Math.max(0, presets.findIndex(preset => preset.id === draft[key]));
    const preset = presets[current]!;
    const set = (next: number) => update(old => ({ ...old, [key]: presets[next]!.id }));
    const step = (direction: number) => set(current + direction >= presets.length ? 0 : current + direction < 0 ? presets.length - 1 : current + direction);
    const model = new OriginalPrefabModel(source.prefab, { nodes, components: {
      [captionLabel.id]: { mText: "窗口" },
      [title.id]: { mText: label },
      // ShrinkContent on one line within the value box keeps the resolution inside it.
      [valueLabel.id]: { mText: `${preset.width}x${preset.height}`, mWidth: valueBox.data.mWidth, mMaxLineCount: 1 },
    } });
    const bindings: OriginalViewBindings = { buttons: {
      [minus!]: { action: () => step(-1) }, [plus!]: { action: () => step(1) },
      [reset!]: { action: () => set(Math.max(0, presets.findIndex(item => item.id === defaults[key]))) },
    } };
    return { model, bindings };
  });
}
