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
  assert.deepEqual(cards.sortOfficialCardEntries([a, b], "total", "desc", false).map((x) => x.situationId), [200, 100]);
});

test("filterAndSortOfficialCards pins exact #id/id matches, respects includeFullLimitBreak, and combines filters", async () => {
  const { filterAndSortOfficialCards } = await server.ssrLoadModule("/src/cards/officialImport.ts");
  const { DEFAULT_OFFICIAL_CARDS_FILTER } = await server.ssrLoadModule("/src/cards/cardDisplayMeta.ts");
  const mk = (id, charId, bandId, rarity, attr, basePerf, lbPerf, skill) => ({
    situationId: id,
    cardId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title: `T${id}`,
    characterId: charId,
    characterName: `C${charId}`,
    bandId,
    bandName: `B${bandId}`,
    rarity,
    attribute: attr,
    statsWithoutLimitBreak: { performance: basePerf, technique: 10000, visual: 10000 },
    statsWithFullLimitBreak: { performance: lbPerf, technique: 10000, visual: 10000 },
    releasedAtByServer: { jp: id * 1000 },
    availableServers: ["jp"],
    expectedVariants: ["normal"],
    ...(skill ? { skill } : {}),
  });
  const list = [
    mk(19, 1, 1, 4, "happy", 10000, 15000, undefined),
    mk(119, 1, 1, 5, "happy", 12000, 12000, { name: "S", description: "", durationSec: 7, timedEffects: [{ kind: "score_up", boostPct: 110, condition: { kind: "always" } }] }),
    mk(219, 6, 2, 4, "cool", 11000, 13000, undefined),
  ];

  // Exact ID pinning for both "19" and "#19"
  for (const kw of ["19", "#19"]) {
    const pinned = filterAndSortOfficialCards(list, { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: kw, sortBy: "situationId", sortDirection: "desc" });
    assert.deepEqual(pinned.map((x) => x.situationId), [19, 219, 119]);
  }

  // includeFullLimitBreak changes sort order
  const baseOrder = filterAndSortOfficialCards(list, { ...DEFAULT_OFFICIAL_CARDS_FILTER, sortBy: "performance", sortDirection: "desc" }, false);
  assert.deepEqual(baseOrder.map((x) => x.situationId), [119, 219, 19]);
  const lbOrder = filterAndSortOfficialCards(list, { ...DEFAULT_OFFICIAL_CARDS_FILTER, sortBy: "performance", sortDirection: "desc" }, true);
  assert.deepEqual(lbOrder.map((x) => x.situationId), [19, 219, 119]);

  // Multi-select attribute OR + skill AND
  const narrowed = filterAndSortOfficialCards(list, {
    ...DEFAULT_OFFICIAL_CARDS_FILTER,
    attributes: ["happy", "cool"],
    skills: ["none"],
    rarities: [4],
    sortBy: "situationId",
    sortDirection: "asc",
  });
  assert.deepEqual(narrowed.map((x) => x.situationId), [19, 219]);
});

test("official card display name uses spaced surname and given name while search ignores spaces and keeps 米歇尔", async () => {
  const { filterAndSortOfficialCards } = await server.ssrLoadModule("/src/cards/officialImport.ts");
  const { DEFAULT_OFFICIAL_CARDS_FILTER, resolveCharacterName } = await server.ssrLoadModule("/src/cards/cardDisplayMeta.ts");
  assert.equal(resolveCharacterName({ kind: "official", characterId: 15 }, { 15: "米歇尔" }), "奥泽 美咲");
  assert.equal(resolveCharacterName({ kind: "official", characterId: 2 }, { 2: "花园多惠" }), "花园 多惠");
  assert.equal(resolveCharacterName({ kind: "official", characterId: 999 }, { 999: "新角色" }), "新角色");

  const base = {
    title: "测试称号",
    bandId: 3,
    bandName: "Hello, Happy World!",
    rarity: 4,
    attribute: "happy",
    resourceSetName: "res015999",
    hasTraining: false,
    statsWithoutLimitBreak: { performance: 10000, technique: 10000, visual: 10000 },
    statsWithFullLimitBreak: { performance: 10000, technique: 10000, visual: 10000 },
    releasedAtByServer: { cn: 1000 },
    availableServers: ["cn"],
    expectedVariants: ["normal"],
    cutInPlacementByVariant: {},
  };
  const misaki = { ...base, situationId: 999, cardId: "00000000-0000-4000-8000-000000000999", characterId: 15, characterName: "米歇尔" };
  const tae = { ...base, situationId: 1000, cardId: "00000000-0000-4000-8000-000000001000", characterId: 2, characterName: "花园 多惠", bandId: 1, bandName: "Poppin'Party" };
  assert.deepEqual(filterAndSortOfficialCards([misaki, tae], { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: "米歇尔" }).map((x) => x.situationId), [999]);
  assert.deepEqual(filterAndSortOfficialCards([misaki, tae], { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: "奥泽美咲" }).map((x) => x.situationId), [999]);
  assert.deepEqual(filterAndSortOfficialCards([misaki, tae], { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: "奥泽 美咲" }).map((x) => x.situationId), [999]);
  assert.deepEqual(filterAndSortOfficialCards([misaki, tae], { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: "花园多惠" }).map((x) => x.situationId), [1000]);
  assert.deepEqual(filterAndSortOfficialCards([misaki, tae], { ...DEFAULT_OFFICIAL_CARDS_FILTER, keyword: "花园 多惠" }).map((x) => x.situationId), [1000]);
});
