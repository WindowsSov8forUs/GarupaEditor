import chinese from "../../data/simulator/chinesePresentation.json";

export const SIMULATOR_CHINESE_FONT = "GarupaSimulatorChinese";
export const SIMULATOR_WORDING = chinese.wording;
const literals: Readonly<Record<string, string>> = chinese.literals;

export function localizeSimulatorText(value: string): string {
  return literals[value] ?? value;
}

/** Numeric/Latin labels retain the original face. Kana identifies Japanese
 * metadata; Han-only metadata defaults to Chinese, with the other face as fallback.
 * This is an editor presentation policy, not an original-client language detector. */
const KANA_PATTERN = /[\u3041-\u3096\u30a1-\u30fa\uff66-\uff9d]/u;

/** True only for actual hiragana/katakana letters; excludes middle dot (・) and prolonged sound mark (ー). */
export function containsJapaneseKana(value: string): boolean {
  return KANA_PATTERN.test(value);
}

export function simulatorTextFonts(value: string, japanese: string): string[] {
  return /[\u3400-\u9fff]/u.test(value) && !containsJapaneseKana(value)
    ? [SIMULATOR_CHINESE_FONT, japanese]
    : [japanese, SIMULATOR_CHINESE_FONT];
}
