// node --test scripts/officialCardCatalog.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const cards = await server.ssrLoadModule("/src/cards/index.ts");
const { requireRgbaPng } = await server.ssrLoadModule("/src/resources/normalizeImagePng.ts");
const { schemaFingerprint } = await server.ssrLoadModule("/src/services/officialMasterShape.ts");

function makeMinimalRgbaPng(width, height) {
  const out = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const dv = new DataView(out.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return out;
}

test("buildOfficialCardCatalog merges 4 regions, filters unreleased, falls back CN->JP->TW->EN, and prefers JP assets", () => {
  const now = 2_000_000;
  const skillBase = {
    masterSkillList: { entries: [{ skillId: 1, skillLevel: 5, duration: 7, description: "{0}秒内得分提升10%" }] },
    masterSkillActivateEffectList: { entries: [{ skillId: 1, skillLevel: 5, seq: 1, colorDescription: "7.0", activateEffectType: "score", activateEffectValueType: "rate", activateCondition: "good", activateEffectValue: 10 }] },
    masterSkillOnceEffectList: { entries: [] },
  };
  const masters = {
    jp: {
      masterBandMap: { entries: { "1": { bandId: 1, bandName: "ポピパ" } } },
      masterCharacterInfoMap: { entries: { "1": { characterId: 1, characterName: "戸山 香澄", bandId: 1 } } },
      masterSituationSkillMap: { entries: { "1": { situationSkillId: 1, skillName: "JPスキル", skillId: 1 } } },
      masterCharacterSituationMap: { entries: {
        "1351": {
          situationId: 1351, characterId: 1, rarity: 4, attribute: "happy", prefix: "JP称号",
          situationSkillId: 1, resourceSetName: "res002048", sdResourceName: "sd002048", releasedAt: 1_000_000,
          parameterMap: { "60": { level: 60, performance: 10000, technique: 9000, visual: 9500 } },
          training: { trainingPerformance: 500, trainingTechnique: 500, trainingVisual: 500 },
        },
        "9999": {
          situationId: 9999, characterId: 1, rarity: 5, attribute: "pure", prefix: "未来卡",
          situationSkillId: 1, resourceSetName: "res999999", releasedAt: 9_000_000,
          parameterMap: { "60": { level: 60, performance: 1, technique: 1, visual: 1 } },
        },
        "8888": {
          situationId: 8888, characterId: 1, rarity: 1, attribute: "cool", prefix: "无日期卡",
          situationSkillId: 1, resourceSetName: "res888888", releasedAt: 0,
          parameterMap: { "1": { level: 1, performance: 1, technique: 1, visual: 1 } },
        },
      } },
      masterCutInSituationPositionListMap: { entries: { "1351": { entries: [{ situationId: 1351, situationStatus: "after_training", positionX: -10, positionY: 30, scale: 1 }] } } },
      ...skillBase,
    },
    cn: {
      masterBandMap: { entries: { "1": { bandId: 1, bandName: "Poppin'Party" } } },
      masterCharacterInfoMap: { entries: { "1": { characterId: 1, characterName: "户山香澄", bandId: 1 } } },
      masterSituationSkillMap: { entries: { "1": { situationSkillId: 1, skillName: "", skillId: 1 } } },
      masterCharacterSituationMap: { entries: {
        "1351": {
          situationId: 1351, characterId: 1, rarity: 4, attribute: "happy", prefix: "国服称号",
          situationSkillId: 1, resourceSetName: "res002048", releasedAt: 1_500_000,
          parameterMap: { "60": { level: 60, performance: 1, technique: 1, visual: 1 } },
        },
      } },
      ...skillBase,
    },
    tw: {
      masterCharacterSituationMap: { entries: {
        "50": {
          situationId: 50, characterId: 1, rarity: 2, attribute: "cool", prefix: "台服独有称号",
          situationSkillId: 1, resourceSetName: "res013002", releasedAt: 1_200_000,
          parameterMap: { "30": { level: 30, performance: 3000, technique: 3000, visual: 3000 } },
        },
      } },
    },
    en: {
      masterCharacterSituationMap: { entries: {
        "2000": {
          situationId: 2000, characterId: 1, rarity: 3, attribute: "pure", prefix: "EN Only",
          situationSkillId: 1, resourceSetName: "res004068", releasedAt: 1_300_000,
          parameterMap: { "50": { level: 50, performance: 5000, technique: 5000, visual: 5000 } },
        },
      } },
    },
  };

  const result = cards.buildOfficialCardCatalog(masters, now);
  assert.equal(result.entries.length, 3);



  const c1351 = result.entries.find((e) => e.situationId === 1351);
  assert.equal(c1351.title, "国服称号");
  assert.equal(c1351.characterName, "户山香澄");
  assert.equal(c1351.bandName, "Poppin'Party");
  // Empty CN skillName falls back to JP!
  assert.equal(c1351.skill.name, "JPスキル");
  assert.deepEqual(c1351.availableServers, ["jp", "cn"]);
  assert.deepEqual(c1351.statsWithoutLimitBreak, { performance: 10500, technique: 9500, visual: 10000 });
  assert.deepEqual(c1351.statsWithFullLimitBreak, { performance: 11300, technique: 10300, visual: 10800 });
  assert.deepEqual(c1351.cutInPlacementByVariant.after_training, { cutInX: -10, cutInY: 30, cutInScale: 1 });

  const urls = cards.officialCardAssetUrls(c1351, "after_training");
  assert.equal(urls.squareThumb[0], "https://bestdori.com/assets/jp/thumb/chara/card00027_rip/res002048_after_training.png");
  assert.equal(urls.squareThumb[1], "https://bestdori.com/assets/cn/thumb/chara/card00027_rip/res002048_after_training.png");
  assert.equal(cards.officialCardThumbBucket(50), "card00001_rip");
  assert.equal(cards.officialCardThumbBucket(2000), "card00040_rip");
});

test("downloadOfficialCardImage skips HTTP 200 HTML and normalizes 182x182 avatars strictly to 180x180", async () => {
  const html = new TextEncoder().encode("<!doctype html><html>missing</html>");
  const avatar182 = makeMinimalRgbaPng(182, 182);
  const avatar180 = makeMinimalRgbaPng(180, 180);

  const calls = [];
  const res = await cards.downloadOfficialCardImage(
    ["https://example.invalid/jp.png", "https://example.invalid/cn.png"],
    {
      label: "avatar",
      fixedSize: cards.CARD_AVATAR_SIZE,
      fetchBlobImpl: async (url, mime) => {
        assert.equal(mime, "image/png");
        calls.push(url);
        if (url.endsWith("jp.png")) return new Blob([html], { type: "text/html" });
        return new Blob([avatar182], { type: "image/png" });
      },
      normalizeImpl: async (_bytes, label, fixedSize) => {
        assert.deepEqual(fixedSize, { width: 180, height: 180 });
        assert.throws(() => requireRgbaPng(avatar182, label, fixedSize), /180x180/);
        requireRgbaPng(avatar180, label, fixedSize);
        return avatar180;
      },
    },
  );
  assert.deepEqual(calls, ["https://example.invalid/jp.png", "https://example.invalid/cn.png"]);
  assert.equal(res.url, "https://example.invalid/cn.png");
  assert.deepEqual(res.bytes, avatar180);
});

test("expectedOfficialCardVariants marks birthday and animation cards as after_training only", () => {
  assert.deepEqual(cards.expectedOfficialCardVariants({ situationType: "birthday", training: {} }), ["after_training"]);
  assert.deepEqual(cards.expectedOfficialCardVariants({ situationType: "animation", training: {} }), ["after_training"]);
  assert.deepEqual(cards.expectedOfficialCardVariants({ situationType: "normal", training: {} }), ["normal", "after_training"]);
  assert.deepEqual(cards.expectedOfficialCardVariants({ situationType: "normal" }), ["normal"]);
});
