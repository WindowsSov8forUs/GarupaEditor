import type { SimulatorOriginalSkinSettings } from "../../simulator/public/contracts";
import { LIGHT_MODE_BRIGHTNESS_DEFAULT, isOriginalLightModeBrightness,
  validateAndFreezeOriginalSkinSettings } from "../../simulator/public/settings";

export interface SimulatorMenuSettings {
  readonly lastTab: number;
  readonly suddenRate: number;
  readonly suddenLane: boolean;
  readonly lightModeBrightness: number;
  readonly hideFastSlow: boolean;
  /** 動作モード: 軽量 (InGameGraphicsMode.Light) rather than 通常; the editor has no Live2D mode. */
  readonly lightGraphicsMode: boolean;
  readonly hideCombo: boolean;
  readonly displayComboPosition: number;
  readonly judgementAdjustValue: number;
  readonly judgementAdjustValueB: number;
  readonly musicVolumePercent: number;
  readonly masterVolumePercent: number;
  readonly systemSeVolumePercent: number;
  readonly systemBgmVolumePercent: number;
  /** The encoder recordings use (编辑器・模拟器设置 → 录制): the graphics card's or the WebView's software one. */
  readonly recordingEncoder: "hardware" | "software";
  readonly skin: SimulatorOriginalSkinSettings;
  readonly rememberedCollaboSkin?: Extract<SimulatorOriginalSkinSettings["special"], { kind: "collabo" }>;
  readonly rememberedLimitedSkin?: Extract<SimulatorOriginalSkinSettings["special"], { kind: "limited" }>;
}
export const DEFAULT_SIMULATOR_MENU_SETTINGS: SimulatorMenuSettings = Object.freeze({
  hideFastSlow: false, lightGraphicsMode: false,
  hideCombo: false, displayComboPosition: 4,
  lastTab: 0,
  suddenRate: 0, suddenLane: false, lightModeBrightness: LIGHT_MODE_BRIGHTNESS_DEFAULT, judgementAdjustValue: 0, judgementAdjustValueB: 0, musicVolumePercent: 70, masterVolumePercent: 100, systemSeVolumePercent: 70, systemBgmVolumePercent: 70,
  recordingEncoder: "hardware",
  skin: Object.freeze({ noteSkin: 0, fieldSkin: 0, tapEffect: 0, judgeSE: 0, directionalFlick: 0,
    directionalFlickEffect: 0, isFixedBG: false, special: Object.freeze({ kind: "none" as const }) }),
});

/**
 * Missing means a pre-menu cache. Present invalid values are rejected; a cache read goes through
 * restoreSimulatorMenuSettings, which resets them and names them.
 */
export function normalizeSimulatorMenuSettings(value: unknown): SimulatorMenuSettings {
  if (value === undefined) return DEFAULT_SIMULATOR_MENU_SETTINGS;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Simulator 设置缓存格式无效。");
  const item = value as Record<string, unknown>;
  for (const [key, min, max] of [
    ["lastTab", 0, 4], ["judgementAdjustValue", -30, 30], ["judgementAdjustValueB", -5, 5],
  ] as const) {
    if (!Number.isInteger(item[key]) || (item[key] as number) < min || (item[key] as number) > max) {
      throw new Error(`Simulator 设置 ${key} 必须是 ${min}～${max} 的整数。`);
    }
  }
  for (const key of ["musicVolumePercent", "masterVolumePercent"] as const) {
    if (typeof item[key] !== "number" || !Number.isFinite(item[key]) || item[key] < 0 || item[key] > 100)
      throw new Error(`Simulator ${key} requires a finite volume in [0,100].`);
  }
  // Legacy caches predate these two local presentation settings. Present invalid values are rejected.
  const hideFastSlow = item.hideFastSlow === undefined ? false : item.hideFastSlow;
  // The former displayStageEffect switch (never shown, always on) is dropped: in the original it is the team live
  // rule display, and the stage effects follow 動作モード instead.
  const lightGraphicsMode = item.lightGraphicsMode === undefined ? false : item.lightGraphicsMode;
  if (typeof hideFastSlow !== "boolean" || typeof lightGraphicsMode !== "boolean")
    throw new Error("Invalid original live-effect switches.");
  const hideCombo = item.hideCombo === undefined ? false : item.hideCombo;
  const displayComboPosition = item.displayComboPosition === undefined ? 4 : item.displayComboPosition;
  if (typeof hideCombo !== "boolean" || !Number.isInteger(displayComboPosition) ||
    (displayComboPosition as number) < 0 || (displayComboPosition as number) > 5)
    throw new Error("Invalid original Combo display settings.");
  const systemSeVolumePercent = item.systemSeVolumePercent === undefined ? 70 : item.systemSeVolumePercent;
  const systemBgmVolumePercent = item.systemBgmVolumePercent === undefined ? 70 : item.systemBgmVolumePercent;
  if (typeof systemBgmVolumePercent !== "number" || !Number.isFinite(systemBgmVolumePercent) || systemBgmVolumePercent < 0 || systemBgmVolumePercent > 100)
    throw new Error("Invalid original system BGM volume.");
  if (typeof systemSeVolumePercent !== "number" || !Number.isFinite(systemSeVolumePercent) || systemSeVolumePercent < 0 || systemSeVolumePercent > 100)
    throw new Error("Invalid original system SE volume.");
  const recordingEncoder = item.recordingEncoder === undefined ? "hardware" : item.recordingEncoder;
  if (recordingEncoder !== "hardware" && recordingEncoder !== "software") throw new Error("Invalid recording encoder.");
  const suddenRate = item.suddenRate === undefined ? 0 : item.suddenRate;
  const suddenLane = item.suddenLane === undefined ? false : item.suddenLane;
  if (!Number.isInteger(suddenRate) || (suddenRate as number) < 0 || (suddenRate as number) > 100 || typeof suddenLane !== "boolean")
    throw new Error("Invalid original Sudden settings.");
  const lightModeBrightness = item.lightModeBrightness === undefined ? LIGHT_MODE_BRIGHTNESS_DEFAULT : item.lightModeBrightness;
  if (!isOriginalLightModeBrightness(lightModeBrightness)) throw new Error("Invalid original Light mode background brightness.");
  const skin = validateAndFreezeOriginalSkinSettings(item.skin);
  if (skin.status !== "ok") throw new Error("Simulator 皮肤设置不符合原作索引范围。");
  const remembered = (kind: "collabo" | "limited", value: unknown) => {
    const legacy = item.rememberedSpecialSkin as { kind?: string } | undefined;
    const candidate = value ?? (skin.value.special.kind === kind ? skin.value.special
      : legacy?.kind === kind ? legacy : undefined);
    if (candidate === undefined) return undefined;
    const checked = validateAndFreezeOriginalSkinSettings({ ...skin.value, special: candidate });
    if (checked.status !== "ok" || checked.value.special.kind !== kind) throw new Error("保存的限定皮肤设置无效。");
    return checked.value.special;
  };
  const rememberedCollaboSkin = remembered("collabo", item.rememberedCollaboSkin) as SimulatorMenuSettings["rememberedCollaboSkin"];
  const rememberedLimitedSkin = remembered("limited", item.rememberedLimitedSkin) as SimulatorMenuSettings["rememberedLimitedSkin"];
  return Object.freeze({ hideFastSlow, lightGraphicsMode, hideCombo, displayComboPosition: displayComboPosition as number, lastTab: item.lastTab as number, judgementAdjustValue: item.judgementAdjustValue as number,
    judgementAdjustValueB: item.judgementAdjustValueB as number,
    musicVolumePercent: item.musicVolumePercent as number, masterVolumePercent: item.masterVolumePercent as number,
    systemSeVolumePercent, systemBgmVolumePercent, recordingEncoder, suddenRate: suddenRate as number, suddenLane, lightModeBrightness, skin: skin.value,
    rememberedCollaboSkin, rememberedLimitedSkin });
}

/** The settings as named on the settings page (CN wording), by the keys that hold each. */
const SETTING_GROUPS: readonly (readonly [readonly string[], string])[] = [
  [["lastTab"], "设置分页"],
  [["judgementAdjustValue"], "判定调节（节奏图标显示时机）"],
  [["judgementAdjustValueB"], "判定调节（判定时机）"],
  [["musicVolumePercent"], "乐曲音量"],
  [["masterVolumePercent"], "总音量"],
  [["hideFastSlow"], "FAST/SLOW 表示"],
  [["lightGraphicsMode"], "动作模式"],
  [["hideCombo", "displayComboPosition"], "连击数显示"],
  [["systemBgmVolumePercent"], "系统音乐音量"],
  [["systemSeVolumePercent"], "系统音效音量"],
  [["recordingEncoder"], "录制编码器"],
  [["suddenRate", "suddenLane"], "节奏图标的出现位置"],
  [["lightModeBrightness"], "背景亮度"],
  [["skin"], "演出皮肤"],
  [["rememberedCollaboSkin", "rememberedLimitedSkin", "rememberedSpecialSkin"], "限定演出皮肤"],
];

/**
 * Settings read back from the cache: each setting that does not pass normalizeSimulatorMenuSettings takes its
 * default, and `reset` names it for the one notice the editor shows. Never silent: the caller must tell the user.
 */
export function restoreSimulatorMenuSettings(value: unknown): { settings: SimulatorMenuSettings; reset: string[] } {
  if (value === undefined) return { settings: DEFAULT_SIMULATOR_MENU_SETTINGS, reset: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { settings: DEFAULT_SIMULATOR_MENU_SETTINGS, reset: ["全部游玩设置"] };
  }
  const item = value as Record<string, unknown>;
  const kept: Record<string, unknown> = { ...DEFAULT_SIMULATOR_MENU_SETTINGS };
  const reset: string[] = [];
  for (const [keys, name] of SETTING_GROUPS) {
    const own = Object.fromEntries(keys.filter(key => key in item).map(key => [key, item[key]]));
    try {
      normalizeSimulatorMenuSettings({ ...DEFAULT_SIMULATOR_MENU_SETTINGS, ...own });
      Object.assign(kept, own);
    } catch {
      reset.push(name);
    }
  }
  try {
    return { settings: normalizeSimulatorMenuSettings(kept), reset };
  } catch {
    // Settings valid one by one but not together: all of them return to their defaults.
    return { settings: DEFAULT_SIMULATOR_MENU_SETTINGS, reset: ["全部游玩设置"] };
  }
}
