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

test("filterAndSortCustomCards handles keyword, multi-dimension filters, skill categories, and recent timestamps", () => {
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

  const byAdded = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, sortKey: "addedAt", sortOrder: "desc" }, {});
  assert.deepEqual(byAdded.map((x) => x.cardId.slice(-1)), ["2", "3", "1"]);

  const byUpdated = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, sortKey: "updatedAt", sortOrder: "desc" }, {});
  assert.deepEqual(byUpdated.map((x) => x.cardId.slice(-1)), ["3", "1", "2"]);

  const byTotal = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, sortKey: "totalPower", sortOrder: "desc" }, {});
  assert.deepEqual(byTotal.map((x) => x.cardId.slice(-1)), ["3", "1", "2"]);

  const noSkill = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, skillCategory: "none" }, {});
  assert.deepEqual(noSkill.map((x) => x.cardId.slice(-1)), ["2"]);

  const neverDie = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, skillCategory: "never_die" }, {});
  assert.deepEqual(neverDie.map((x) => x.cardId.slice(-1)), ["3"]);

  const selected = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, selectedOnly: true }, { displayCardId: items[0].cardId });
  assert.deepEqual(selected.map((x) => x.cardId.slice(-1)), ["1"]);

  const keyword = meta.filterAndSortCustomCards(items, { ...meta.DEFAULT_CARD_FILTER_STATE, keyword: "美竹兰" }, {});
  assert.deepEqual(keyword.map((x) => x.cardId.slice(-1)), ["2"]);
});
