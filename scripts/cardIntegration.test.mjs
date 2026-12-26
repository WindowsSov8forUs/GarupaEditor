// node --test scripts/cardIntegration.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const cards = await server.ssrLoadModule("/src/cards/index.ts");
const { resolveEffectiveLaunchCardRefs } = await server.ssrLoadModule("/src/app/simulator/buildSimulatorLaunchDescriptor.ts");
const { ApplicationResourceManager } = await server.ssrLoadModule("/src/resources/applicationResourceManager.ts");
const { MemoryApplicationResourceBackend } = await server.ssrLoadModule("/src/resources/memoryResourceBackend.ts");
const { observeResourceIntegrity } = await server.ssrLoadModule("/src/resources/sha256.ts");
const { CARD_DISPLAY_PORTRAIT_REF, CARD_LIGHT_BACKGROUND_REF, DISPLAY_IMAGE_REF } = await server.ssrLoadModule("/src/resources/displayImage.ts");
const { canonicalJson } = await server.ssrLoadModule("/src/project/chartProject.ts");

function makePng(tagByte, width = 180, height = 180) {
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x08, 0x06, 0x00, 0x00, 0x00, tagByte & 0xff,
  ]);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return bytes;
}

test("resolveEffectiveLaunchCardRefs enforces live/rehearsal and custom background priority", async () => {
  const backend = new MemoryApplicationResourceBackend();
  const manager = new ApplicationResourceManager(backend, { createObjectUrl: () => "blob:t", revokeObjectUrl: () => {} });
  await manager.initialize();

  const full = makePng(1, 1334, 1002);
  const trim = makePng(2, 1024, 1024);
  const thumb = makePng(3, 180, 180);
  const refOf = async (bytes, fileName) => {
    const res = await observeResourceIntegrity(bytes);
    return { sha256: res.value.sha256, byteLength: res.value.byteLength, mimeType: "image/png", fileName };
  };
  const rFull = await refOf(full, "full.png");
  const rTrim = await refOf(trim, "trim.png");
  const rThumb = await refOf(thumb, "thumb.png");
  const cardId = cards.officialCardId(1351);
  await cards.saveCustomCard(manager, {
    format: cards.CARD_FORMAT,
    schemaVersion: 1,
    cardId,
    title: "测试",
    character: { kind: "official", characterId: 2 },
    band: { kind: "official", bandId: 1 },
    rarity: 3,
    attribute: "pure",
    activeVariant: "after_training",
    variants: { after_training: { fullArt: rFull, standingTrim: rTrim, squareThumb: rThumb } },
    stats: { performance: 10000, technique: 10000, visual: 10000 },
  }, { [rFull.sha256]: full, [rTrim.sha256]: trim, [rThumb.sha256]: thumb });

  await manager.setDisplayImage(makePng(9, 100, 100));
  let prefs = await cards.selectDisplayCard(manager, cardId, {});
  prefs = await cards.selectLightBackgroundCard(manager, cardId, prefs);

  // Live with no chart custom background: uses card portrait + card light background.
  assert.deepEqual(resolveEffectiveLaunchCardRefs(manager, prefs, "live", null), {
    displayImageRef: CARD_DISPLAY_PORTRAIT_REF,
    lightBackgroundRef: CARD_LIGHT_BACKGROUND_REF,
  });

  // Live WITH chart custom background: chart background wins over card light background.
  const chartBg = { id: "workspace/current/chart-media/illust-background/ABCDEF" };
  assert.deepEqual(resolveEffectiveLaunchCardRefs(manager, prefs, "live", chartBg), {
    displayImageRef: CARD_DISPLAY_PORTRAIT_REF,
    lightBackgroundRef: chartBg,
  });

  // Rehearsal: light mode card background MUST NOT apply; display portrait still uses selected card.
  assert.deepEqual(resolveEffectiveLaunchCardRefs(manager, prefs, "rehearsal", null), {
    displayImageRef: CARD_DISPLAY_PORTRAIT_REF,
    lightBackgroundRef: null,
  });

  // Clearing displayCardId restores independent local display image without deleting cards.
  prefs = await cards.selectDisplayCard(manager, null, prefs);
  assert.equal(resolveEffectiveLaunchCardRefs(manager, prefs, "live", null).displayImageRef.id, DISPLAY_IMAGE_REF.id);
  assert.notEqual(await cards.readCustomCard(manager, cardId), null);
});
