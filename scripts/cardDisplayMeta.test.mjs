// node --test scripts/cardDisplayMeta.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const meta = await server.ssrLoadModule("/src/cards/cardDisplayMeta.ts");

test("sprite mappings match reverse CardThumbnail spec", () => {
  assert.equal(meta.getRarityFrameSprite(1, "happy"), "frame_n_happy");
  assert.equal(meta.getRarityFrameSprite(2, "cool"), "frame_r_silver");
  assert.equal(meta.getRarityFrameSprite(3, "pure"), "frame_s_gold");
  assert.equal(meta.getRarityFrameSprite(4, "powerful"), "frame_ss_rainbow");
  assert.equal(meta.getRarityFrameSprite(5, "happy"), "frame_ur_orange");
  assert.equal(meta.getStarSprite("normal"), "icon_rarity_yellow");
  assert.equal(meta.getStarSprite("after_training"), "icon_rarity_rainbow");
  assert.equal(meta.getBandMarkSprite({ kind: "official", bandId: 1 }), "bandmark_popipa");
  assert.equal(meta.getBandMarkSprite({ kind: "official", bandId: 45 }), "bandmark_mygo");
  assert.equal(meta.getBandMarkSprite({ kind: "custom", name: "X" }), null);
});

test("filterAndSortMyCards supports multi-select OR within dimension, AND across dimensions, custom band+character keys, and tie-breakers", () => {
  const mk = (id, title, band, character, rarity, attr, stats, skill, addedAt, updatedAt) => ({
    ref: { id: `user/cards/${id}` },
    cardId: id,
    addedAt,
    updatedAt,
    manifest: {
      format: "GarupaEditor.CustomCard",
      schemaVersion: 1,
      cardId: id,
      title,
      character,
      band,
      rarity,
      attribute: attr,
      activeVariant: "normal",
      variants: { normal: { fullArt: { sha256: "A".repeat(64), byteLength: 1, mimeType: "image/png", fileName: "a.png" }, squareThumb: { sha256: "A".repeat(64), byteLength: 1, mimeType: "image/png", fileName: "b.png" } } },
      stats,
      ...(skill ? { skill } : {}),
    },
  });
  const items = [
    mk("00000000-0000-4000-8000-000000000001", "A", { kind: "official", bandId: 1 }, { kind: "official", characterId: 1 }, 5, "cool", { performance: 12000, technique: 10000, visual: 10000 }, { name: "S1", description: "", durationSec: 7, timedEffects: [{ kind: "score_up", boostPct: 110, condition: { kind: "always" } }] }, 10, 100),
    mk("00000000-0000-4000-8000-000000000002", "B", { kind: "official", bandId: 2 }, { kind: "official", characterId: 6 }, 4, "cool", { performance: 12000, technique: 11000, visual: 10000 }, undefined, 20, 200),
    mk("00000000-0000-4000-8000-000000000003", "C", { kind: "official", bandId: 5 }, { kind: "official", characterId: 21 }, 4, "happy", { performance: 12000, technique: 10000, visual: 10000 }, { name: "S3", description: "", durationSec: 7, onceEffects: [{ kind: "life_delta", value: 300 }], timedEffects: [] }, 30, 300),
    mk("00000000-0000-4000-8000-000000000004", "D", { kind: "custom", name: "BandX" }, { kind: "custom", name: "Alice" }, 3, "pure", { performance: 9000, technique: 9000, visual: 9000 }, { name: "S4", description: "", durationSec: 7, timedEffects: [{ kind: "damage_shield" }] }, 40, 400),
    mk("00000000-0000-4000-8000-000000000005", "E", { kind: "custom", name: "BandY" }, { kind: "custom", name: "Alice" }, 3, "pure", { performance: 9000, technique: 9000, visual: 9000 }, { name: "S5", description: "", durationSec: 7, timedEffects: [{ kind: "never_die" }] }, 50, 500),
  ];

  // OR within attribute/rarity + AND across dimensions
  const coolOrHappyHigh = meta.filterAndSortMyCards(items, {
    ...meta.DEFAULT_MY_CARDS_FILTER,
    attributes: ["cool", "happy"],
    rarities: [4, 5],
    sortBy: "performance",
    sortDirection: "desc",
  }, {});
  // All three tie at performance=12000; tie-breaker orders by total power desc (2: 33000), then updatedAt desc (3 > 1)
  assert.deepEqual(coolOrHappyHigh.map((x) => x.cardId.slice(-1)), ["2", "3", "1"]);

  // Custom band+character key distinguishes identical custom character names across bands
  const keyX = meta.getCardBandCharacterKey({ kind: "custom", name: "BandX" }, { kind: "custom", name: "Alice" });
  const keyY = meta.getCardBandCharacterKey({ kind: "custom", name: "BandY" }, { kind: "custom", name: "Alice" });
  assert.notEqual(keyX, keyY);
  const onlyX = meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, characters: [keyX] }, {});
  assert.deepEqual(onlyX.map((x) => x.cardId.slice(-1)), ["4"]);

  // Multi-select skills including `none`
  const skillsMulti = meta.filterAndSortMyCards(items, {
    ...meta.DEFAULT_MY_CARDS_FILTER,
    skills: ["none", "never_die"],
    sortBy: "addedAt",
    sortDirection: "asc",
  }, {});
  assert.deepEqual(skillsMulti.map((x) => x.cardId.slice(-1)), ["2", "5"]);

  // selectedOnly + hasActiveCardFilters
  assert.equal(meta.hasActiveCardFilters(meta.DEFAULT_MY_CARDS_FILTER, "mine"), false);
  assert.equal(meta.hasActiveCardFilters({ ...meta.DEFAULT_MY_CARDS_FILTER, keyword: "A" }, "mine"), false);
  assert.equal(meta.hasActiveCardFilters({ ...meta.DEFAULT_MY_CARDS_FILTER, selectedOnly: true }, "mine"), true);
  assert.equal(meta.hasActiveCardFilters({ ...meta.DEFAULT_MY_CARDS_FILTER, selectedOnly: true }, "official"), false);
  assert.equal(meta.getCardBadgeValue({ performance: 1, technique: 2, visual: 3 }, "performance"), 1);
  assert.equal(meta.getCardBadgeValue({ performance: 1, technique: 2, visual: 3 }, "addedAt"), 6);
  assert.equal(meta.getCardSelectionStatusText(true, true), "展示・背景");
  assert.equal(meta.getCardSelectionStatusText(true, false), "展示中");
  assert.equal(meta.getCardSelectionStatusText(false, true), "背景中");
  assert.equal(meta.getCardSelectionStatusText(false, false), null);
});

test("filterAndSortMyCards handles recent timestamps, total power, selectedOnly, and keyword", () => {
  const mk = (id, title, charId, bandId, rarity, attr, stats, skill, addedAt, updatedAt) => ({
    ref: { id: `user/cards/${id}` },
    cardId: id,
    addedAt,
    updatedAt,
    manifest: {
      format: "GarupaEditor.CustomCard",
      schemaVersion: 1,
      cardId: id,
      title,
      character: { kind: "official", characterId: charId },
      band: { kind: "official", bandId },
      rarity,
      attribute: attr,
      activeVariant: "normal",
      variants: { normal: { fullArt: { sha256: "A".repeat(64), byteLength: 1, mimeType: "image/png", fileName: "a.png" }, squareThumb: { sha256: "A".repeat(64), byteLength: 1, mimeType: "image/png", fileName: "b.png" } } },
      stats,
      ...(skill ? { skill } : {}),
    },
  });
  const items = [
    mk("00000000-0000-4000-8000-000000000001", "星夜", 1, 1, 5, "happy", { performance: 12000, technique: 10000, visual: 10000 }, { name: "共鸣", description: "", durationSec: 7, timedEffects: [{ kind: "score_up", boostPct: 110, condition: { kind: "always" } }] }, 100, 300),
    mk("00000000-0000-4000-8000-000000000002", "夕阳", 6, 2, 3, "cool", { performance: 8000, technique: 9000, visual: 8000 }, undefined, 200, 200),
    mk("00000000-0000-4000-8000-000000000003", "守望", 21, 5, 4, "pure", { performance: 10000, technique: 12000, visual: 11000 }, { name: "盾", description: "", durationSec: 7, onceEffects: [{ kind: "life_delta", value: 450 }], timedEffects: [{ kind: "never_die" }] }, 150, 500),
  ];
  assert.deepEqual(meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, sortBy: "addedAt", sortDirection: "desc" }, {}).map((x) => x.cardId.slice(-1)), ["2", "3", "1"]);
  assert.deepEqual(meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, sortBy: "updatedAt", sortDirection: "desc" }, {}).map((x) => x.cardId.slice(-1)), ["3", "1", "2"]);
  assert.deepEqual(meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, sortBy: "total", sortDirection: "desc" }, {}).map((x) => x.cardId.slice(-1)), ["3", "1", "2"]);
  assert.deepEqual(meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, selectedOnly: true }, { displayCardId: items[0].cardId }).map((x) => x.cardId.slice(-1)), ["1"]);
  assert.deepEqual(meta.filterAndSortMyCards(items, { ...meta.DEFAULT_MY_CARDS_FILTER, keyword: "美竹兰" }, {}).map((x) => x.cardId.slice(-1)), ["2"]);
  const tae = mk("00000000-0000-4000-8000-000000000009", "星光", 2, 1, 4, "happy", { performance: 10000, technique: 10000, visual: 10000 }, undefined, 50, 50);
  assert.deepEqual(meta.filterAndSortMyCards([tae, ...items], { ...meta.DEFAULT_MY_CARDS_FILTER, keyword: "花园多惠" }, {}).map((x) => x.cardId.slice(-1)), ["9"]);
  assert.deepEqual(meta.filterAndSortMyCards([tae, ...items], { ...meta.DEFAULT_MY_CARDS_FILTER, keyword: "花园 多惠" }, {}).map((x) => x.cardId.slice(-1)), ["9"]);
});

test("card and simulator font selection detects real kana and ignores middle dot and prolonged sound mark", async () => {
  const loc = await server.ssrLoadModule("/src/simulator/scene/presentationLocalization.ts");
  assert.equal(loc.containsJapaneseKana("星降る夜に"), true);
  assert.equal(meta.cardContentFontFamily("星降る夜に"), meta.CARD_JAPANESE_FONT_FAMILY);
  assert.equal(loc.simulatorTextFonts("星降る夜に", "TTShinGoM")[0], "TTShinGoM");

  assert.equal(loc.containsJapaneseKana("極上、楽園気分"), false);
  assert.equal(meta.cardContentFontFamily("極上、楽園気分"), undefined);
  assert.equal(loc.simulatorTextFonts("極上、楽園気分", "TTShinGoM")[0], loc.SIMULATOR_CHINESE_FONT);

  assert.equal(loc.containsJapaneseKana("Poppin'Party 12345"), false);
  assert.equal(meta.cardContentFontFamily("Poppin'Party 12345"), undefined);

  assert.equal(loc.containsJapaneseKana("认真・幸存者"), false);
  assert.equal(meta.cardContentFontFamily("认真・幸存者"), undefined);
  assert.equal(loc.simulatorTextFonts("认真・幸存者", "TTShinGoM")[0], loc.SIMULATOR_CHINESE_FONT);
  assert.equal(loc.containsJapaneseKana("测试ー卡"), false);
  assert.equal(meta.cardContentFontFamily("测试ー卡"), undefined);
});
