import { isPlainRecord } from "../isRecord";

export const DEFAULT_PLAYBACK_LINE_POSITION_PERCENT = 0;
export const DEFAULT_PLAYBACK_FOLLOW_ENABLED = true;
export const DEFAULT_EDITOR_VERTICAL_ZOOM = 1;
export const EDITOR_VERTICAL_ZOOM_MIN = 0.1;
export const EDITOR_VERTICAL_ZOOM_MAX = 10;

export interface RestoredEditorPreferences {
  playbackLinePositionPercent: number;
  playbackFollowEnabled: boolean;
  editorVerticalZoom: number;
}

export function normalizePlaybackLinePositionPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_PLAYBACK_LINE_POSITION_PERCENT;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function normalizePlaybackFollowEnabled(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_PLAYBACK_FOLLOW_ENABLED;
}

export function normalizeEditorVerticalZoom(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_EDITOR_VERTICAL_ZOOM;
  }
  return Math.max(EDITOR_VERTICAL_ZOOM_MIN, Math.min(EDITOR_VERTICAL_ZOOM_MAX, value));
}

export function parseSettingsSnapshot(rawJson: string | null | undefined): {
  snapshot: Record<string, unknown> | null;
  corrupt: boolean;
  error?: unknown;
} {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return { snapshot: null, corrupt: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson) as unknown;
  } catch (error) {
    return { snapshot: null, corrupt: true, error };
  }
  if (!isPlainRecord(parsed)) {
    return { snapshot: null, corrupt: true };
  }
  return { snapshot: parsed, corrupt: false };
}

export function restoreEditorPreferencesFromSnapshot(
  snapshot: Record<string, unknown>,
): RestoredEditorPreferences {
  return {
    playbackLinePositionPercent: normalizePlaybackLinePositionPercent(snapshot.playbackLinePositionPercent),
    playbackFollowEnabled: normalizePlaybackFollowEnabled(snapshot.playbackFollowEnabled),
    editorVerticalZoom: normalizeEditorVerticalZoom(snapshot.editorVerticalZoom),
  };
}

const CARD_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** App-level custom card selections; never stored inside chart project (.gcp) files. */
export interface CardSelectionPreferences {
  readonly displayCardId?: string;
  readonly lightBackgroundCardId?: string;
}

export function normalizeCardIdPreference(value: unknown): string | undefined {
  return typeof value === "string" && CARD_UUID_PATTERN.test(value) ? value : undefined;
}

export function restoreCardSelectionPreferencesFromSnapshot(
  snapshot: Record<string, unknown>,
): CardSelectionPreferences {
  const displayCardId = normalizeCardIdPreference(snapshot.displayCardId);
  const lightBackgroundCardId = normalizeCardIdPreference(snapshot.lightBackgroundCardId);
  return {
    ...(displayCardId ? { displayCardId } : {}),
    ...(lightBackgroundCardId ? { lightBackgroundCardId } : {}),
  };
}
