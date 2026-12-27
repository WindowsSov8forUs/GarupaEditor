// node --test scripts/customCardLibrary.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const cards = await server.ssrLoadModule("/src/cards/index.ts");
const { ApplicationResourceManager } = await server.ssrLoadModule("/src/resources/applicationResourceManager.ts");
const { MemoryApplicationResourceBackend } = await server.ssrLoadModule("/src/resources/memoryResourceBackend.ts");
const { observeResourceIntegrity } = await server.ssrLoadModule("/src/resources/sha256.ts");
const {
  CARD_DISPLAY_PORTRAIT_REF,
  CARD_LIGHT_BACKGROUND_REF,
  DEFAULT_DISPLAY_IMAGE_REF,
  DISPLAY_IMAGE_REF,
} = await server.ssrLoadModule("/src/resources/displayImage.ts");
const {
  restoreCardSelectionPreferencesFromSnapshot,
  restoreEditorPreferencesFromSnapshot,
} = await server.ssrLoadModule("/src/app/editorSettingsSnapshot.ts");

function makePng(tagByte) {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, tagByte & 0xff,
  ]);
}

function makeManager() {
  const backend = new MemoryApplicationResourceBackend();
  const objectUrls = { createObjectUrl: () => "blob:test", revokeObjectUrl: () => {} };
  return { backend, manager: new ApplicationResourceManager(backend, objectUrls) };
}

async function makeRef(bytes, fileName) {
  const integrity = await observeResourceIntegrity(bytes);
  assert.equal(integrity.status, "accepted");
  return { sha256: integrity.value.sha256, byteLength: integrity.value.byteLength, mimeType: "image/png", fileName };
}

async function makeCardFixture(cardId = cards.officialCardId(100)) {
  const media = {};
  const add = async (tag, name) => {
    const bytes = makePng(tag);
    const ref = await makeRef(bytes, name);
    media[ref.sha256] = bytes;
    return ref;
  };
  const manifest = {
    format: cards.CARD_FORMAT,
    schemaVersion: 1,
    cardId,
    title: "测试卡",
    character: { kind: "official", characterId: 1 },
    band: { kind: "official", bandId: 1 },
    rarity: 4,
    attribute: "pure",
    activeVariant: "after_training",
    variants: {
      normal: {
        fullArt: await add(11, "n-full.png"),
        squareThumb: await add(12, "n-thumb.png"),
        // No standingTrim on normal variant intentionally.
      },
      after_training: {
        fullArt: await add(21, "a-full.png"),
        standingTrim: await add(22, "a-trim.png"),
        squareThumb: await add(23, "a-thumb.png"),
      },
    },
    stats: { performance: 10000, technique: 10000, visual: 10000 },
  };
  return { manifest, media };
}

test("card library persists addedAt/updatedAt outside card.json and rolls back failed updates", async () => {
  const { manager } = makeManager();
  await manager.initialize();
  const { manifest, media } = await makeCardFixture();

  const saved1 = await cards.saveCustomCard(manager, manifest, media, {}, { nowMs: 1000 });
  assert.equal(saved1.card.addedAt, 1000);
  assert.equal(saved1.card.updatedAt, 1000);

  // Failed update (missing unstored blob) leaves previous card untouched.
  const badPng = makePng(99);
  const badRef = await makeRef(badPng, "missing.png");
  const badManifest = { ...manifest, title: "坏更新", variants: { ...manifest.variants, normal: { ...manifest.variants.normal, fullArt: badRef } } };
  await assert.rejects(() => cards.saveCustomCard(manager, badManifest, {}, {}, { nowMs: 2000 }));
  const afterFail = await cards.readCustomCard(manager, manifest.cardId);
  assert.equal(afterFail.manifest.title, "测试卡");
  assert.equal(afterFail.addedAt, 1000);
  assert.equal(afterFail.updatedAt, 1000);

  // Valid update reusing existing blobs preserves addedAt and refreshes updatedAt.
  const saved2 = await cards.saveCustomCard(manager, { ...manifest, title: "新标题" }, {}, {}, { nowMs: 5000 });
  assert.equal(saved2.card.addedAt, 1000);
  assert.equal(saved2.card.updatedAt, 5000);
  assert.equal("addedAt" in saved2.card.manifest, false);
  assert.equal("updatedAt" in saved2.card.manifest, false);

  const listed = await cards.listCustomCards(manager);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0].manifest.title, "新标题");
});

test("derived images sync on variant switch, preserve independent display-image, and fall back on delete", async () => {
  const { manager, backend } = makeManager();
  await manager.initialize();
  // User's independent local display image.
  const localUserPng = makePng(200);
  const userRes = await manager.setDisplayImage(localUserPng);
  assert.equal(userRes.status, "accepted");

  const { manifest, media } = await makeCardFixture();
  await cards.saveCustomCard(manager, manifest, media, {}, { nowMs: 1000 });

  let prefs = await cards.selectDisplayCard(manager, manifest.cardId, {});
  prefs = await cards.selectLightBackgroundCard(manager, manifest.cardId, prefs);
  assert.equal(cards.resolveDisplayImageRef(manager, prefs).id, CARD_DISPLAY_PORTRAIT_REF.id);
  assert.equal(cards.resolveLightBackgroundRef(manager, prefs).id, CARD_LIGHT_BACKGROUND_REF.id);
  // Independent user display image must remain untouched.
  assert.equal(manager.hasInstalledRecord(DISPLAY_IMAGE_REF), true);

  // Legacy migration must retain custom cards and all 3 managed user images.
  const mig = await backend.finalizeLegacyMediaMigration([]);
  assert.equal(mig.status, "accepted");
  assert.equal(mig.value.archivedUserCount, 0);
  assert.equal(manager.hasInstalledRecord(DISPLAY_IMAGE_REF), true);
  assert.equal(manager.hasInstalledRecord(CARD_DISPLAY_PORTRAIT_REF), true);
  assert.equal(manager.hasInstalledRecord(CARD_LIGHT_BACKGROUND_REF), true);
  assert.equal((await cards.readCustomCard(manager, manifest.cardId)) !== null, true);

  // Switching activeVariant to `normal` (no standingTrim) clears displayCardId and removes card-display-portrait,
  // while keeping lightBackgroundCardId synced to normal.fullArt and keeping user's local display-image untouched.
  const switched = await cards.setCardActiveVariant(manager, manifest.cardId, "normal", prefs, { nowMs: 2000 });
  prefs = switched.prefs;

  assert.equal(prefs.displayCardId, undefined);
  assert.equal(prefs.lightBackgroundCardId, manifest.cardId);
  assert.equal(cards.resolveDisplayImageRef(manager, prefs).id, DISPLAY_IMAGE_REF.id);

  // Re-selecting display card fails while active variant lacks standingTrim.
  await assert.rejects(() => cards.selectDisplayCard(manager, manifest.cardId, prefs), /透明立绘/);

  // Deleting active light background card clears preference and falls back to null.
  const deleted = await cards.deleteCustomCard(manager, manifest.cardId, prefs);
  assert.equal(deleted.prefs.lightBackgroundCardId, undefined);

  assert.equal(manager.hasInstalledRecord(CARD_LIGHT_BACKGROUND_REF), false);

  // Removing user's local display-image falls back to builtin default.
  await manager.remove(DISPLAY_IMAGE_REF);
  assert.equal(cards.resolveDisplayImageRef(manager, deleted.prefs).id, DEFAULT_DISPLAY_IMAGE_REF.id);
});

test("card selection preferences validate lowercase UUIDs without affecting existing editor preference restore", () => {
  const id1 = cards.officialCardId(1);
  const restored = restoreCardSelectionPreferencesFromSnapshot({
    displayCardId: id1,
    lightBackgroundCardId: "NOT-A-UUID",
  });
  assert.deepEqual(restored, { displayCardId: id1 });
  assert.deepEqual(restoreEditorPreferencesFromSnapshot({ displayCardId: id1 }), {
    playbackLinePositionPercent: 0,
    playbackFollowEnabled: true,
    editorVerticalZoom: 1,
  });
});

test("portrait placement passthrough and 1024-height bake geometry", async () => {
  const raw = makePng(88);
  assert.equal(cards.isDefaultPortraitPlacement(undefined), true);
  assert.equal(cards.isDefaultPortraitPlacement({ portraitOffsetX: 0, portraitOffsetY: 0, portraitScale: 1 }), true);
  assert.equal(cards.isDefaultPortraitPlacement({ portraitOffsetX: 10 }), false);
  // Default placement passes raw bytes straight through (works without canvas in Node).
  assert.equal(await cards.bakePortraitPlacement(raw, undefined), raw);
  assert.equal(await cards.bakePortraitPlacement(raw, { portraitOffsetX: 0, portraitOffsetY: 0, portraitScale: 1 }), raw);
  // Non-default placement locks height at 1024, computes drawX relative to baseWidth, and expands rightward only.
  assert.deepEqual(
    cards.computeBakedPortraitDrawRect(1024, 1024, { portraitOffsetX: 30, portraitOffsetY: -20, portraitScale: 1.5 }),
    { canvasWidth: 1310, canvasHeight: 1024, drawX: -226, drawY: -276, drawWidth: 1536, drawHeight: 1536 },
  );
  assert.deepEqual(
    cards.computeBakedPortraitDrawRect(1024, 1024, { portraitOffsetX: 200, portraitOffsetY: 0, portraitScale: 1 }),
    { canvasWidth: 1224, canvasHeight: 1024, drawX: 200, drawY: 0, drawWidth: 1024, drawHeight: 1024 },
  );
});

test("unreadable or future-version card is isolated into broken list without hiding valid cards", async () => {
  const manager = new ApplicationResourceManager(new MemoryApplicationResourceBackend(), {
    createObjectUrl: () => "blob:x",
    revokeObjectUrl: () => {},
  });
  await manager.initialize();
  const { manifest, media } = await makeCardFixture();
  await cards.saveCustomCard(manager, manifest, media, {}, { nowMs: 1000 });
  const futureId = cards.officialCardId(999);
  const installed = await manager.installCustomCard({
    cardId: futureId,
    title: "future",
    manifestJson: JSON.stringify({ format: cards.CARD_FORMAT, schemaVersion: 2, cardId: futureId }),
    media: [],
  });
  assert.equal(installed.status, "accepted");
  const listed = await cards.listCustomCards(manager);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0].cardId, manifest.cardId);
  assert.equal(listed.broken.length, 1);
  assert.equal(listed.broken[0].cardId, futureId);
  assert.match(listed.broken[0].reason, /版本/);
});
