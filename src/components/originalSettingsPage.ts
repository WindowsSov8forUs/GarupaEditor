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
import { OriginalPrefabModel, ORIGINAL_PREFABS, ORIGINAL_WORDING, originalRef, type OriginalData, type OriginalOverrides } from "./originalPrefabModel";
import type { OriginalButtonBinding, OriginalRadioBinding, OriginalSliderBinding, OriginalViewBindings } from "./OriginalPrefabView";
import { ORIGINAL_SCROLL_POPUP_WIDTH, originalScrollPopupBox } from "./OriginalScrollPopupList";

/**
 * The 录制 section (borrowed from 系统设置's Row_System) holds the encoder list: it is drawn in place of the
 * おすすめストーリー紹介 title bar's sprite (this id), under the 画面固定 bar renamed 编码器, the list's row lined up
 * with the bar's ends.
 */
export const RECORDING_ENCODER_HOST = 453;
export const RECORDING_ENCODER_BAR_WIDTH = 920;
export const RECORDING_ENCODER_INDENT = 24;
/** The list's own width such that its row spans the bar from the indent to the bar's right end. */
export const RECORDING_ENCODER_LIST_WIDTH = RECORDING_ENCODER_BAR_WIDTH - RECORDING_ENCODER_INDENT
  - (originalScrollPopupBox().width - ORIGINAL_SCROLL_POPUP_WIDTH);

export interface OriginalSettingsDraft {
  options: EditorOptionSettings; fps: number; alpha: number; combo: boolean;
}
export interface OriginalWindowDraft {
  /** Editor and simulator window preset ids (desktop only). */
  window: string; playbackWindow: string;
}
export interface OriginalWindowPreset { id: string; width: number; height: number }
export const ORIGINAL_SETTINGS_PAGES = ["livesettingstabpage", "liveeffectvolumetabpage", "liveskintabpage", "systemtabpage"] as const;
type PageUpdate = (change: (previous: OriginalSettingsDraft) => OriginalSettingsDraft) => void;

export function buildOriginalSettingsPage(page: number, draft: OriginalSettingsDraft, update: PageUpdate,
  openGuide?: (key: OriginalSettingsGuideKey) => void, openRhythmAdjust?: () => void) {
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
  const disabledRadio = (controllerId: number, index: number) => {
    const controller = source.components.get(controllerId)!;
    radios[originalRef(controller.data.radioButtonManager)] = { index, disabled: true };
  };
  const disabledNumber = (id: number, text: string) => {
    const controller = source.components.get(id)!;
    const label = originalRef(controller.data.label ?? controller.data.valueLabel);
    components[label] = { mText: text };
    for (const button of source.components.values()) {
      if (button.kind === "StarUIButton" && source.isWithin(button.node, controller.node)) buttons[button.id] = { disabled: true };
    }
  };
  const volume = (id: number, value: number, changed: (value: number) => void, minimum = 0) => {
    const controller = source.components.get(id)!;
    const title = [...source.components.values()].find(item => item.kind === "UILabel" &&
      source.isWithin(item.node, controller.node) && source.nodes.get(item.node)?.path.endsWith("/bg/text"));
    sliders[originalRef(controller.data.slider)] = { value, onChange: percent => changed(Math.fround(Math.max(minimum / 100, percent / 100)) * 100), label: title ? source.text(title) : "" };
    components[originalRef(controller.data.valueLabel)] = { mText: originalSoundVolumeLabel(value) };
    buttons[originalRef(controller.data.defaultButton)] = { action: () => changed(70) };
  };
  const disabledVolume = (id: number) => {
    const controller = source.components.get(id)!;
    const title = [...source.components.values()].find(item => item.kind === "UILabel" &&
      source.isWithin(item.node, controller.node) && source.nodes.get(item.node)?.path.endsWith("/bg/text"));
    sliders[originalRef(controller.data.slider)] = { value: 0, label: title ? source.text(title) : "" };
    components[originalRef(controller.data.valueLabel)] = { mText: originalSoundVolumeLabel(0) };
    buttons[originalRef(controller.data.defaultButton)] = { disabled: true };
  };
  const wording = (key: string) => {
    const value = ORIGINAL_WORDING[key];
    if (value === undefined) throw new Error(`Missing original wording ${key}.`);
    return value.replace(/\\n/g, "\n");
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
    // LowLatencySoundMode is always hidden in the original client (10.1.4); all other authored rows stay visible,
    // with unimplemented features rendered disabled at their factual or original default values.
    hideChildren(`${root}/LiveMode`, ["LowLatencySoundMode"]);
    hideChildren(`${root}/LiveMode/Grid`, ["LowLatencySoundModeDescription"]);
    const blockNames: Readonly<Record<string, string>> = {
      liveEffectBlockTransform: "LiveEffect",
      memberIllustCutInBlockTransform: "MemberIllustCutin",
      live3dBlockTransform: "3DLive",
      mvBlockTransform: "MV",
      lightModeBlockTransform: "LightMode",
      liveSoundVolumeBlockTransform: "LiveSoundVolume",
      liveVibrationBlockTransform: "LiveVibration",
    };
    for (const block of runtime.effectBlocks) {
      const name = blockNames[block.field];
      if (name) place(`${root}/${name}`, block.position[1]!);
    }
    // UIGrid#870 (cellHeight 25, hideInactive 1) repositions HighFrequencyModeDescription below ResolutionTypeDescription.
    place(`${root}/LiveMode/Grid/HighFrequencyModeDescription`, -25);
    // initialize3DQualityRecommendLabel (10.1.4 0x38fdcf8): fallback index 1 ("标准") sits at x = 156.
    place(`${root}/3DLive/Star3DLiveQuality/label`, source.nodeAt(`${root}/3DLive/Star3DLiveQuality/label`).position.y, 156);
    // Runtime ※ descriptions (first line only for FPS note; the MV/3D fixed-60 line does not hold in the editor).
    const fpsNote = source.components.get(701)!;
    components[839] = { mText: wording("dialog_liveSettings_3dCutinModeMessage") };
    components[718] = { mText: wording("dialog_liveSettings_inGameResolutionAdvice") };
    components[fpsNote.id] = { mText: source.text(fpsNote).split("\n")[0] };
    components[824] = { mText: wording("dialog_liveSettings_cutin3DMode_Message") };
    components[829] = { mText: wording("dialog_liveSettings_cutinLive2dMode_Message") };
    components[682] = { mText: wording("dialog_liveSettings_cutinLightMode_Message") };
    // 動作モード retains all 3 original options with Live2D disabled.
    const graphicsManager = originalRef(source.components.get(790)!.data.radioButtonManager);
    radios[graphicsManager] = {
      index: draft.options.simulatorSettings.lightGraphicsMode ? 2 : 1,
      disabledOptions: [0],
      onChange: index => native("lightGraphicsMode", index === 2),
    };
    checkboxes[697] = { checked: false, disabled: true };
    radio(598, draft.fps === 120 ? 0 : 1, index => update(old => ({ ...old, fps: index === 0 ? 120 : 60 })));
    boolean(676, !draft.options.simulatorSettings.hideFastSlow, value => native("hideFastSlow", !value));
    boolean(863, draft.combo, value => update(old => ({ ...old, combo: value })));
    number(657, draft.alpha, 30, 100, 10, value => update(old => ({ ...old, alpha: value })), value => `${value}%`);
    number(757, draft.options.simulatorSettings.lightModeBrightness, LIGHT_MODE_BRIGHTNESS_MIN, LIGHT_MODE_BRIGHTNESS_MAX, 10,
      value => native("lightModeBrightness", value), value => `${value}%`, LIGHT_MODE_BRIGHTNESS_DEFAULT);
    volume(825, draft.options.simulatorSettings.musicVolumePercent, value => native("musicVolumePercent", value), 0.01);
    volume(684, draft.options.noteSeVolumePercent, value => option("noteSeVolumePercent", value));
    // Disabled unimplemented rows at factual or original default values.
    disabledRadio(713, 1); // 3D切入模式 OFF
    disabledRadio(761, 0); // 演出画面清晰度 标准
    disabledRadio(837, 0); // 舞台演出 标准
    disabledRadio(857, 1); // FEVER 演出 轻量
    disabledRadio(692, 1); // 技能窗口 OFF
    disabledRadio(702, 1); // 技能效果 OFF
    disabledRadio(834, 1); // 团队演出规则 OFF
    disabledRadio(817, 2); // 3D切入 OFF (3 options)
    disabledRadio(812, 2); // MV切入 OFF (3 options)
    disabledRadio(712, 2); // 普通切入 OFF (3 options)
    disabledRadio(784, 1); // 3D切入画质 标准
    disabledNumber(838, "70%"); // 3D演出模式亮度 (100 - 30)
    disabledNumber(779, "80%"); // 3D切入模式亮度 (100 - 20)
    disabledRadio(602, 0); // MV播放画质 高
    disabledRadio(706, 0); // MV演出模式画质 高
    disabledRadio(729, 0); // MV资源保留 ON
    disabledRadio(754, 0); // 轻量模式背景设置 随机队员
    disabledVolume(793); // 演出语音 0
    disabledRadio(596, 1); // 点击时振动 OFF
  } else if (page === 2) {
    // LiveSkinSettings.initSpecialSkinRow: insert the authored row and move the
    // ordinary choices to the source next-row position (-615).
    place("Contents/ScrollView/Contents/MovableContents", -615);
    disabledRadio(249, 1); // 活动演出背景 OFF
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
    // SystemTabPage.onInitialize (10.1.4 0x3902668 / 0x3902c7c / 0x3902d50 / 0x39026cc) hides the mutually exclusive
    // "already downloaded" labels and the multi-play caution text so download buttons do not overlap.
    hideChildren("Contents/ScrollView/Contents/Row_Download", ["label"]);
    hideChildren("Contents/ScrollView/Contents/Row_Download/FullVoice/Body", ["ON"]);
    hideChildren("Contents/ScrollView/Contents/Row_Download/LiveResource/Body", ["AlreadyDownload"]);
    hideChildren("Contents/ScrollView/Contents/Row_Download/MVData/AllDownload", ["AlreadyDownload"]);
    volume(345, draft.options.simulatorSettings.systemBgmVolumePercent,
      value => native("systemBgmVolumePercent", value), 0.01);
    volume(477, draft.options.simulatorSettings.systemSeVolumePercent,
      value => native("systemSeVolumePercent", value));
    disabledVolume(461); // 系统语音 0
    for (const id of [379, 485, 479, 457, 358, 458, 456]) disabledRadio(id, 1); // 系统 7 项 OFF
    for (const id of [495, 349, 484, 466]) buttons[id] = { disabled: true }; // 下载/清除 4 按钮置灰
    for (const id of [474, 481]) disabledRadio(id, 1); // 通知 2 项 OFF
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
 * The desktop editor's 窗口 section for the GarupaEditor 设置 page. Each row reuses the
 * 演出设定 page's rhythm-icon caption and size stepper with its authored row pitch, placed
 * at the given `sectionY`; the stepper wraps like the page's numbers.
 */
export function buildOriginalWindowSection(draft: OriginalWindowDraft,
  update: (change: (previous: OriginalWindowDraft) => OriginalWindowDraft) => void,
  presets: readonly OriginalWindowPreset[], defaults: { window: string; playbackWindow: string },
  sectionY: number) {
  const source = new OriginalPrefabModel(ORIGINAL_PREFABS.livesettingstabpage!);
  const root = "Contents/ScrollView/Contents";
  const rhythm = source.nodeAt(`${root}/RhythmIcon`), combo = source.nodeAt(`${root}/Combo`);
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
