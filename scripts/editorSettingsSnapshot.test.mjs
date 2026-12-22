import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const {
  DEFAULT_EDITOR_VERTICAL_ZOOM,
  DEFAULT_PLAYBACK_FOLLOW_ENABLED,
  DEFAULT_PLAYBACK_LINE_POSITION_PERCENT,
  normalizeEditorVerticalZoom,
  normalizePlaybackFollowEnabled,
  normalizePlaybackLinePositionPercent,
  parseSettingsSnapshot,
  restoreEditorPreferencesFromSnapshot,
} = await server.ssrLoadModule("/src/app/editorSettingsSnapshot.ts");
const { normalizeEditorOptionSettings, DEFAULT_EDITOR_OPTION_SETTINGS } = await server.ssrLoadModule("/src/chartCore.ts");

test("legacy snapshot with deprecated verticalScalePercent and missing new fields restores cleanly", () => {
  const legacyJson = JSON.stringify({
    schemaVersion: 2,
    appOptionSettings: {
      rhythmNoteSpeed: 10.4,
      colorAssistEnabled: false,
      longLineBrightnessPercent: 60,
      noteSeVolumePercent: 45,
      verticalScalePercent: 175,
    },
    playbackFps: 120,
    playbackMvAlphaPercent: 70,
  });

  const parsed = parseSettingsSnapshot(legacyJson);
  assert.equal(parsed.corrupt, false);
  assert.ok(parsed.snapshot);

  const options = normalizeEditorOptionSettings(parsed.snapshot.appOptionSettings);
  assert.equal("verticalScalePercent" in options, false);
  assert.equal("verticalScalePercent" in DEFAULT_EDITOR_OPTION_SETTINGS, false);
  assert.equal(options.rhythmNoteSpeed, 10.4);
  assert.equal(options.colorAssistEnabled, false);
  assert.equal(options.longLineBrightnessPercent, 60);
  assert.equal(options.noteSeVolumePercent, 45);

  const prefs = restoreEditorPreferencesFromSnapshot(parsed.snapshot);
  assert.deepEqual(prefs, {
    playbackLinePositionPercent: DEFAULT_PLAYBACK_LINE_POSITION_PERCENT,
    playbackFollowEnabled: DEFAULT_PLAYBACK_FOLLOW_ENABLED,
    editorVerticalZoom: DEFAULT_EDITOR_VERTICAL_ZOOM,
  });
});

test("playback line position, follow flag, and vertical zoom normalize boundary and invalid values", () => {
  assert.equal(normalizePlaybackLinePositionPercent(-15), 0);
  assert.equal(normalizePlaybackLinePositionPercent(25.4), 25);
  assert.equal(normalizePlaybackLinePositionPercent(140), 100);
  assert.equal(normalizePlaybackLinePositionPercent(Number.NaN), 0);
  assert.equal(normalizePlaybackLinePositionPercent("25"), 0);
  assert.equal(normalizePlaybackLinePositionPercent(null), 0);

  assert.equal(normalizePlaybackFollowEnabled(false), false);
  assert.equal(normalizePlaybackFollowEnabled(true), true);
  assert.equal(normalizePlaybackFollowEnabled("false"), true);
  assert.equal(normalizePlaybackFollowEnabled(null), true);

  assert.equal(normalizeEditorVerticalZoom(0.01), 0.1);
  assert.equal(normalizeEditorVerticalZoom(2.35), 2.35);
  assert.equal(normalizeEditorVerticalZoom(42), 10);
  assert.equal(normalizeEditorVerticalZoom(Number.NaN), 1);
  assert.equal(normalizeEditorVerticalZoom(Number.POSITIVE_INFINITY), 1);
  assert.equal(normalizeEditorVerticalZoom(null), 1);
  assert.equal(normalizeEditorVerticalZoom(""), 1);
});

test("corrupt or non-object settings cache reports corrupt without throwing", () => {
  assert.deepEqual(parseSettingsSnapshot(""), { snapshot: null, corrupt: false });
  assert.deepEqual(parseSettingsSnapshot(null), { snapshot: null, corrupt: false });
  assert.equal(parseSettingsSnapshot("{not json").corrupt, true);
  assert.equal(parseSettingsSnapshot("[1,2,3]").corrupt, true);
  assert.equal(parseSettingsSnapshot("\"hello\"").corrupt, true);
});
