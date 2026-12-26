// node --test scripts/cardEditorHelpers.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const { computeCoverCropRect, detectSupportedAudioMime } = await server.ssrLoadModule("/src/cards/cardImagePrep.ts");

test("computeCoverCropRect handles landscape, portrait, zoom, and pan clamping", () => {
  // Exact aspect match -> full image
  assert.deepEqual(computeCoverCropRect(1000, 1000, 180, 180), { sx: 0, sy: 0, sw: 1000, sh: 1000 });
  // Wide image cropped to square -> centered horizontal slice
  assert.deepEqual(computeCoverCropRect(2000, 1000, 180, 180), { sx: 500, sy: 0, sw: 1000, sh: 1000 });
  // Pan right clamps to right edge
  assert.deepEqual(computeCoverCropRect(2000, 1000, 180, 180, { panX: 5 }), { sx: 1000, sy: 0, sw: 1000, sh: 1000 });
  // Zoom 2x halves crop dimensions
  assert.deepEqual(computeCoverCropRect(1000, 1000, 180, 180, { zoom: 2 }), { sx: 250, sy: 250, sw: 500, sh: 500 });
});

test("detectSupportedAudioMime handles mime types and file extensions", () => {
  assert.equal(detectSupportedAudioMime("a.ogg", "audio/ogg; codecs=opus"), "audio/ogg");
  assert.equal(detectSupportedAudioMime("voice.mp3", ""), "audio/mpeg");
  assert.equal(detectSupportedAudioMime("bad.txt", "text/plain"), null);
});
