// node --test scripts/officialImport.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const cards = await server.ssrLoadModule("/src/cards/index.ts");

function makePng(tagByte, width, height) {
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

test("classifyOfficialImportOutcome covers all 3 missing-image tiers", () => {
  const full = makePng(1, 1334, 1002);
  const trim = makePng(2, 1024, 1024);
  const thumb = makePng(3, 180, 180);

  // All usable, all trims present
  assert.deepEqual(
    cards.classifyOfficialImportOutcome("[称号]香澄", ["normal", "after_training"], {
      normal: { fullArt: full, standingTrim: trim, squareThumb: thumb },
      after_training: { fullArt: full, standingTrim: trim, squareThumb: thumb },
    }),
    { kind: "success", message: "已导入卡牌「[称号]香澄」" },
  );

  // Missing standingTrim on single variant
  const singleTrim = cards.classifyOfficialImportOutcome("[称号]香澄", ["normal", "after_training"], {
    normal: { fullArt: full, standingTrim: null, squareThumb: thumb },
    after_training: { fullArt: full, standingTrim: trim, squareThumb: thumb },
  });
  assert.equal(singleTrim.kind, "warning");
  assert.match(singleTrim.message, /「特训前」缺少透明立绘/);

  // Missing standingTrim across all variants
  const noTrim = cards.classifyOfficialImportOutcome("[称号]香澄", ["after_training"], {
    after_training: { fullArt: full, standingTrim: null, squareThumb: thumb },
  });
  assert.equal(noTrim.kind, "warning");
  assert.match(noTrim.message, /Bestdori 缺少该卡的透明立绘/);

  // Only one variant complete on dual-variant card
  const oneVariant = cards.classifyOfficialImportOutcome("[称号]香澄", ["normal", "after_training"], {
    normal: { fullArt: null, standingTrim: null, squareThumb: null },
    after_training: { fullArt: full, standingTrim: trim, squareThumb: thumb },
  });
  assert.equal(oneVariant.kind, "warning");
  assert.match(oneVariant.message, /仅获取到「特训后」的卡面资源/);

  // None usable / corrupt
  assert.equal(cards.classifyOfficialImportOutcome("X", ["after_training"], {}, false).kind, "error");
  assert.match(cards.classifyOfficialImportOutcome("X", ["after_training"], {}, true).message, /无效或已损坏/);
});

test("buildManifestFromOfficialEntry respects expectedVariants, limitBreak toggle, and save-as-new ID", async () => {
  const full = makePng(1, 1334, 1002);
  const trim = makePng(2, 1024, 1024);
  const thumb = makePng(3, 180, 180);
  const entry = {
    situationId: 1152,
    cardId: cards.officialCardId(1152),
    characterId: 1,
    characterName: "户山香澄",
    bandId: 1,
    bandName: "Poppin'Party",
    title: "生日",
    rarity: 4,
    attribute: "happy",
    resourceSetName: "res001050",
    sdResourceName: "sd001050",
    situationType: "birthday",
    hasTraining: true,
    expectedVariants: ["after_training"],
    availableServers: ["jp"],
    releasedAtByServer: { jp: 1 },
    statsWithoutLimitBreak: { performance: 10000, technique: 10000, visual: 10000 },
    statsWithFullLimitBreak: { performance: 10800, technique: 10800, visual: 10800 },
    cutInPlacementByVariant: { after_training: { cutInX: 5, cutInY: -10, cutInScale: 1.1 } },
  };
  const customId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const built = await cards.buildManifestFromOfficialEntry(entry, {
    after_training: { fullArt: full, standingTrim: trim, squareThumb: thumb },
  }, { includeFullLimitBreak: true, cardIdOverride: customId });

  assert.equal(built.manifest.cardId, customId);
  assert.equal(built.manifest.activeVariant, "after_training");
  assert.equal(built.manifest.variants.normal, undefined);
  assert.deepEqual(built.manifest.stats, { performance: 10800, technique: 10800, visual: 10800 });
  assert.deepEqual(built.manifest.variants.after_training.placement, { cutInX: 5, cutInY: -10, cutInScale: 1.1 });
  assert.equal(built.outcome.kind, "success");
  assert.equal(Object.keys(built.media).length, 3);
});

test("sortOfficialCardEntries supports releaseOrder, situationId, rarity, and limitBreak stats", () => {
  const base = {
    characterId: 1, characterName: "户山香澄", bandId: 1, bandName: "Poppin'Party",
    title: "测试", attribute: "happy", resourceSetName: "res", hasTraining: false,
    expectedVariants: ["normal"], availableServers: ["jp"], cutInPlacementByVariant: {},
  };
  const a = {
    ...base, situationId: 100, cardId: cards.officialCardId(100), rarity: 3,
    releasedAtByServer: { jp: 2000 },
    statsWithoutLimitBreak: { performance: 1000, technique: 500, visual: 200 },
    statsWithFullLimitBreak: { performance: 1200, technique: 500, visual: 200 },
  };
  const b = {
    ...base, situationId: 200, cardId: cards.officialCardId(200), rarity: 5,
    releasedAtByServer: { jp: 1000 },
    statsWithoutLimitBreak: { performance: 800, technique: 900, visual: 100 },
    statsWithFullLimitBreak: { performance: 1500, technique: 900, visual: 100 },
  };
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "releaseOrder", "desc").map((x) => x.situationId), [100, 200]);
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "situationId", "asc").map((x) => x.situationId), [100, 200]);
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "rarity", "desc").map((x) => x.situationId), [200, 100]);
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "performance", "desc", false).map((x) => x.situationId), [100, 200]);
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "performance", "desc", true).map((x) => x.situationId), [200, 100]);
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "totalPower", "desc", false).map((x) => x.situationId), [200, 100]);
});
