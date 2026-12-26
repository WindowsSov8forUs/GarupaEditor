// node --test scripts/customCards.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { zipSync } from "fflate";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const cards = await server.ssrLoadModule("/src/cards/index.ts");
const { observeResourceIntegrity } = await server.ssrLoadModule("/src/resources/sha256.ts");

function makePng(tagByte, width = 180, height = 180, colorType = 6, interlace = 0) {
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x08, colorType, 0x00, 0x00, interlace, tagByte & 0xff,
  ]);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  return bytes;
}

async function makeRef(bytes, fileName, mimeType = "image/png") {
  const integrity = await observeResourceIntegrity(bytes);
  assert.equal(integrity.status, "accepted");
  return {
    sha256: integrity.value.sha256,
    byteLength: integrity.value.byteLength,
    mimeType,
    fileName,
  };
}

async function makeSampleCard(cardId = cards.officialCardId(1351)) {
  const fullNormal = makePng(1, 1334, 1002);
  const thumbNormal = makePng(2, 180, 180);
  const fullAfter = makePng(3, 1334, 1002);
  const trimAfter = makePng(4, 1024, 1024);
  const thumbAfter = makePng(5, 180, 180);
  const oggVoice = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]);
  const media = {};
  const add = async (bytes, name, mime) => {
    const ref = await makeRef(bytes, name, mime);
    media[ref.sha256] = bytes;
    return ref;
  };
  const manifest = {
    format: cards.CARD_FORMAT,
    schemaVersion: cards.CARD_SCHEMA_VERSION,
    cardId,
    title: "测试称号",
    character: { kind: "official", characterId: 1 },
    band: { kind: "official", bandId: 1 },
    rarity: 5,
    attribute: "happy",
    activeVariant: "after_training",
    variants: {
      normal: {
        fullArt: await add(fullNormal, "secret_normal.png"),
        squareThumb: await add(thumbNormal, "my-local-thumb.png"),
      },
      after_training: {
        fullArt: await add(fullAfter, "after_raw.png"),
        standingTrim: await add(trimAfter, "trim_raw.png"),
        squareThumb: await add(thumbAfter, "thumb_raw.png"),
        placement: { portraitOffsetX: -12, portraitOffsetY: 8, portraitScale: 1.05, cutInX: 10, cutInY: -4, cutInScale: 0.9 },
      },
    },
    stats: { performance: 14500, technique: 13680, visual: 14020 },
    skill: {
      name: "星夜共鸣",
      description: "7.0秒内得分提升95%，全员HAPPY时提升115%",
      durationSec: 7,
      timedEffects: [
        {
          kind: "score_up",
          boostPct: 95,
          condition: { kind: "until_great_or_below" },
          unificationBonus: { condition: "same_attribute", attribute: "happy", boostPct: 115 },
        },
        { kind: "score_up", boostPct: 80, condition: { kind: "always" } },
      ],
    },
    stageChibi: { kind: "official", assetCode: "sd001048" },
    cutIn: { text: "闪耀吧！", voice: await add(oggVoice, "voice_local.ogg", "audio/ogg") },
  };
  return { manifest, media };
}

test("officialCardId generates deterministic lowercase UUID", () => {
  assert.equal(cards.officialCardId(1351), "00000000-0000-4000-8000-000000000547");
  assert.equal(cards.isOfficialCardId(cards.officialCardId(1)), true);
  assert.equal(cards.isOfficialCardId("9b2e6f70-4c1b-4d8e-9c2a-71a4f08e1201"), false);
  assert.throws(() => cards.officialCardId(-1));
});

test("validateCustomCardManifest supports omitted skill and rejects empty skill or custom stageChibi", async () => {
  const { manifest } = await makeSampleCard();
  manifest.variants.normal.fullArt.fileName = "C:\\Users\\alice\\secret_normal.png";
  assert.throws(() => cards.validateCustomCardManifest(manifest), /文件名不安全/);

  const skillless = await makeSampleCard();
  delete skillless.manifest.skill;
  assert.equal(cards.validateCustomCardManifest(skillless.manifest).skill, undefined);
  const archived = await cards.writeGccardArchive(skillless.manifest, skillless.media);
  const readBack = await cards.readGccardArchive(archived);
  assert.equal(readBack.manifest.skill, undefined);

  const emptySkill = await makeSampleCard();
  emptySkill.manifest.skill = { name: "空", description: "", durationSec: 5, timedEffects: [] };
  assert.throws(() => cards.validateCustomCardManifest(emptySkill.manifest), /至少需要包含一项/);

  const customChibi = await makeSampleCard();
  const dummyRef = customChibi.manifest.variants.normal.fullArt;
  customChibi.manifest.stageChibi = { kind: "custom", texture: dummyRef, atlas: dummyRef };
  assert.throws(() => cards.validateCustomCardManifest(customChibi.manifest), /仅支持官方服装代号/);
});

test("gccard round-trip is byte-deterministic and strips local fileNames", async () => {
  const { manifest, media } = await makeSampleCard();
  const archive1 = await cards.writeGccardArchive(manifest, media);
  const archive2 = await cards.writeGccardArchive(manifest, media);
  assert.deepEqual(archive1, archive2);

  const read = await cards.readGccardArchive(archive1);
  assert.equal(read.manifest.variants.normal.fullArt.fileName, "full-art-normal.png");
  assert.equal(read.manifest.variants.after_training.standingTrim.fileName, "standing-trim-after-training.png");
  assert.equal(read.manifest.cutIn.voice.fileName, "cut-in-voice.ogg");
  assert.equal(Object.keys(read.media).length, 6);
  const archive3 = await cards.writeGccardArchive(read.manifest, read.media);
  assert.deepEqual(archive3, archive1);
  const text = new TextDecoder().decode(archive1);
  assert.equal(text.includes("secret_normal"), false);
  assert.equal(text.includes("voice_local"), false);
});

test("gccard deduplicates identical media blobs across slots", async () => {
  const shared = makePng(99);
  const ref = await makeRef(shared, "local.png");
  const manifest = {
    format: cards.CARD_FORMAT,
    schemaVersion: 1,
    cardId: cards.officialCardId(2),
    title: "复用媒体",
    character: { kind: "custom", name: "测试角色" },
    band: { kind: "custom", name: "测试乐队" },
    rarity: 3,
    attribute: "cool",
    activeVariant: "normal",
    variants: { normal: { fullArt: ref, squareThumb: ref } },
    stats: { performance: 1, technique: 2, visual: 3 },
    skill: { name: "S", description: "D", durationSec: 5, timedEffects: [{ kind: "damage_shield" }] },
  };
  const archive = await cards.writeGccardArchive(manifest, { [ref.sha256]: shared });
  const parsed = await cards.readGccardArchive(archive);
  assert.equal(Object.keys(parsed.media).length, 1);
  assert.equal(parsed.manifest.variants.normal.fullArt.fileName, "full-art-normal.png");
  assert.equal(parsed.manifest.variants.normal.squareThumb.fileName, "square-thumb-normal.png");
});

test("gccard rejects corruption, unknown version, undeclared entries, traversal, duplicates, lowercase hash, and bad magic", async () => {
  const { manifest, media } = await makeSampleCard();
  const normalized = cards.normalizeManifestForExport(manifest);
  const baseFiles = {
    "card.json": new TextEncoder().encode(cards.canonicalCardJson(normalized)),
    ...Object.fromEntries(Object.entries(media).map(([hash, bytes]) => [`media/${hash}`, bytes])),
  };
  const zip = (files) => zipSync(files, { level: 0 });

  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    "card.json": new TextEncoder().encode(cards.canonicalCardJson({ ...normalized, schemaVersion: 2 })),
  })), /版本/);

  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    "extra.txt": new Uint8Array([1, 2, 3]),
  })), /未在清单中声明/);

  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    "../escape.txt": new Uint8Array([1]),
  })), /越界|无效/);

  const firstHash = Object.keys(media)[0];
  const missingFiles = { ...baseFiles };
  delete missingFiles[`media/${firstHash}`];
  await assert.rejects(() => cards.readGccardArchive(zip(missingFiles)), /缺少/);

  const badBytes = media[firstHash].slice();
  badBytes[badBytes.length - 1] ^= 0xff;
  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    [`media/${firstHash}`]: badBytes,
  })), /SHA-256/);

  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    [`media/${firstHash}`]: new Uint8Array([1, 2]),
  })), /大小/);

  const lowerFiles = { ...baseFiles };
  delete lowerFiles[`media/${firstHash}`];
  lowerFiles[`media/${firstHash.toLowerCase()}`] = media[firstHash];
  await assert.rejects(() => cards.readGccardArchive(zip(lowerFiles)), /未在清单中声明/);

  await assert.rejects(() => cards.readGccardArchive(zip({
    ...baseFiles,
    "CARD.JSON": baseFiles["card.json"],
  })), /重复/);

  const fakePng = new TextEncoder().encode("<html>not a png</html>");
  const fakeRef = await makeRef(fakePng, "fake.png", "image/png");
  const fakeManifest = {
    ...normalized,
    activeVariant: "normal",
    variants: { normal: { fullArt: fakeRef, squareThumb: fakeRef } },
  };
  await assert.rejects(() => cards.readGccardArchive(zip({
    "card.json": new TextEncoder().encode(cards.canonicalCardJson(fakeManifest)),
    [`media/${fakeRef.sha256}`]: fakePng,
  })), /RGBA PNG/);

  // Reject JPEG mime type in manifest
  const jpgRef = await makeRef(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "a.jpg", "image/jpeg");
  assert.throws(() => cards.validateCustomCardManifest({
    ...normalized,
    activeVariant: "normal",
    variants: { normal: { fullArt: jpgRef, squareThumb: normalized.variants.normal.squareThumb } },
  }), /不支持的媒体类型/);

  // Reject non-RGBA (RGB colorType=2) PNG, interlaced PNG, and 182x182 squareThumb
  for (const [label, badPng, slot, pattern] of [
    ["rgb", makePng(41, 180, 180, 2, 0), "fullArt", /RGBA PNG/],
    ["interlaced", makePng(42, 180, 180, 6, 1), "fullArt", /RGBA PNG/],
    ["182x182", makePng(43, 182, 182, 6, 0), "squareThumb", /180×180/],
  ]) {
    const badRef = await makeRef(badPng, `${label}.png`, "image/png");
    const badManifest = {
      ...normalized,
      activeVariant: "normal",
      variants: {
        normal: {
          fullArt: slot === "fullArt" ? badRef : normalized.variants.normal.fullArt,
          squareThumb: slot === "squareThumb" ? badRef : normalized.variants.normal.squareThumb,
        },
      },
    };
    const badMedia = { ...media, [badRef.sha256]: badPng };
    await assert.rejects(() => cards.writeGccardArchive(badManifest, badMedia), pattern);
  }
});

test("extractGccardsFromZip supports per-entry faults, same basenames in different folders, and whole-zip guards", async () => {
  const c1 = await makeSampleCard(cards.officialCardId(1));
  const c2 = await makeSampleCard(cards.officialCardId(2));
  const g1 = await cards.writeGccardArchive(c1.manifest, c1.media);
  const g2 = await cards.writeGccardArchive(c2.manifest, c2.media);

  // Different subdirectories with same basename + Unicode path + __MACOSX ignored
  const sameNameBundle = zipSync({
    "popipa/card.gccard": g1,
    "卡组/card.GCCARD": g2,
    "__MACOSX/._card.gccard": new Uint8Array([0]),
    "README.txt": new TextEncoder().encode("ignore me"),
  }, { level: 0 });
  const both = await cards.extractGccardsFromZip(sameNameBundle);
  assert.equal(both.length, 2);
  assert.equal(both.every((item) => item.ok), true);
  assert.deepEqual(both.map((item) => item.manifest.cardId), [cards.officialCardId(1), cards.officialCardId(2)]);

  // One good + one corrupt in the same zip -> good card preserved, bad entry marked invalid
  const mixedCorrupt = zipSync({
    "a/good.gccard": g1,
    "b/bad.gccard": new Uint8Array([1, 2, 3, 4]),
  }, { level: 0 });
  const mixedResult = await cards.extractGccardsFromZip(mixedCorrupt);
  assert.equal(mixedResult.length, 2);
  assert.equal(mixedResult[0].ok, true);
  assert.equal(mixedResult[0].manifest.cardId, cards.officialCardId(1));
  assert.equal(mixedResult[1].ok, false);
  assert.equal(mixedResult[1].reason, "invalid");

  // One normal + one oversize entry -> normal preserved, oversize reported with basename message
  const bigCard = await makeSampleCard(cards.officialCardId(3));
  const bigPng = new Uint8Array(2048);
  bigPng.set(makePng(77), 0);
  const bigRef = await makeRef(bigPng, "big.png");
  bigCard.manifest.variants.normal.fullArt = bigRef;
  bigCard.media[bigRef.sha256] = bigPng;
  const gBig = await cards.writeGccardArchive(bigCard.manifest, bigCard.media);
  const mixedSize = zipSync({
    "ok.gccard": g1,
    "huge.gccard": gBig,
  }, { level: 0 });
  const sizeResult = await cards.extractGccardsFromZip(mixedSize, { maxEntryBytes: g1.byteLength + 100 });
  assert.equal(sizeResult.length, 2);
  const hugeRes = sizeResult.find((item) => item.entryPath === "huge.gccard");
  const okRes = sizeResult.find((item) => item.entryPath === "ok.gccard");
  assert.equal(okRes.ok, true);
  assert.equal(hugeRes.ok, false);
  assert.equal(hugeRes.reason, "oversize");
  assert.match(hugeRes.message, /「huge\.gccard」超过 .*未能从压缩包导入，可解压后单独导入/);

  // Whole-zip rejection: traversal, exact duplicate full path, total size exceeded, >200 cards
  await assert.rejects(() => cards.extractGccardsFromZip(zipSync({
    "../bad.txt": new Uint8Array([1]),
    "ok.gccard": g1,
  }, { level: 0 })), /越界|无效/);

  await assert.rejects(() => cards.extractGccardsFromZip(zipSync({
    "a/dup.gccard": g1,
    "A/DUP.gccard": g2,
  }, { level: 0 })), /重复/);

  await assert.rejects(() => cards.extractGccardsFromZip(sameNameBundle, { maxTotalBytes: 100 }), /总大小/);
});

test("computeOfficialCardStats and STANDARD_CARD_STATS_BY_RARITY match official tables", () => {
  assert.deepEqual(cards.STANDARD_CARD_STATS_BY_RARITY, {
    1: 2630,
    2: 5370,
    3: 10030,
    4: 11360,
    5: 11890,
  });
  assert.deepEqual(cards.standardCardStatsForRarity(5), { performance: 11890, technique: 11890, visual: 11890 });

  const lbRows = [
    { rarity: 5, rank: 1, risePerformance: 250, riseTechniue: 250, riseVisual: 250 },
    { rarity: 5, rank: 2, risePerformance: 250, riseTechniue: 250, riseVisual: 250 },
    { rarity: 5, rank: 3, risePerformance: 250, riseTechniue: 250, riseVisual: 250 },
    { rarity: 5, rank: 4, risePerformance: 250, riseTechniue: 250, riseVisual: 250 },
  ];
  const situation = {
    rarity: 5,
    parameterMap: {
      "1": { level: 1, performance: 1000, technique: 1000, visual: 1000 },
      "60": { level: 60, performance: 10000, technique: 9000, visual: 9500 },
    },
    training: { trainingPerformance: 1500, trainingTechnique: 1500, trainingVisual: 1500, trainingLevelLimit: 10 },
    episodes: {
      entries: [
        { appendPerformance: 200, appendTechnique: 300, appendVisual: 250 },
        { appendPerformance: 500, appendTechnique: 600, appendVisual: 550 },
      ],
    },
  };
  assert.deepEqual(cards.computeOfficialCardStats(situation), {
    performance: 12200,
    technique: 11400,
    visual: 11800,
  });
  assert.deepEqual(cards.computeOfficialCardStats(situation, { includeFullLimitBreak: true, limitBreakRows: lbRows }), {
    performance: 13200,
    technique: 12400,
    visual: 12800,
  });
  for (const [rarity, bonus] of [[1, 200], [2, 400], [3, 600], [4, 800], [5, 1000]]) {
    const base = { rarity, parameterMap: { "1": { level: 1, performance: 10, technique: 20, visual: 30 } } };
    assert.deepEqual(cards.computeOfficialCardStats(base, { includeFullLimitBreak: true }), {
      performance: 10 + bonus,
      technique: 20 + bonus,
      visual: 30 + bonus,
    });
  }
});

test("convertOfficialSkill converts all 86 real JP SLv.5 official skills and passes strict manifest validation", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/officialSkillsLv5.json", import.meta.url), "utf8"));
  assert.equal(fixture.skills.length, 86);

  const fakeRef = {
    sha256: "A".repeat(64),
    byteLength: 100,
    mimeType: "image/png",
    fileName: "full-art-normal.png",
  };
  const convertedById = new Map();
  for (const row of fixture.skills) {
    const skill = cards.convertOfficialSkill(fixture.skills, fixture.activateEffects, fixture.onceEffects, row.skillId, 5, `Skill ${row.skillId}`);
    assert.equal(skill.description.includes("{0}"), false, `skill #${row.skillId} has unreplaced {0}`);
    assert.equal(skill.description.includes("{1}"), false, `skill #${row.skillId} has unreplaced {1}`);
    const validated = cards.validateCustomCardManifest({
      format: cards.CARD_FORMAT,
      schemaVersion: 1,
      cardId: cards.officialCardId(row.skillId),
      title: "T",
      character: { kind: "official", characterId: 1 },
      band: { kind: "official", bandId: 1 },
      rarity: 5,
      attribute: "happy",
      activeVariant: "normal",
      variants: { normal: { fullArt: fakeRef, squareThumb: fakeRef } },
      stats: { performance: 1, technique: 1, visual: 1 },
      skill,
    });
    convertedById.set(row.skillId, validated.skill);
  }
  assert.equal(convertedById.size, 86);

  assert.deepEqual(convertedById.get(37).timedEffects, [
    { kind: "score_up", boostPct: 95, condition: { kind: "until_great_or_below" }, unificationBonus: { condition: "same_band", bandId: 1, boostPct: 115 } },
    { kind: "score_up", boostPct: 80, condition: { kind: "always" } },
  ]);
  assert.deepEqual(convertedById.get(59).timedEffects, [
    { kind: "score_up", boostPct: 125, condition: { kind: "perfect_only" }, greatOrBelow: "zero" },
  ]);
  assert.deepEqual(convertedById.get(60).timedEffects, [
    { kind: "score_up", boostPct: 90, condition: { kind: "always" } },
    { kind: "never_die" },
  ]);
  assert.deepEqual(convertedById.get(61).timedEffects, [
    { kind: "score_up", boostPct: 100, condition: { kind: "always" }, perfectStack: { addPct: 0.5, maxBoostPct: 150 } },
  ]);
  assert.deepEqual(convertedById.get(62).timedEffects, [
    { kind: "score_up", boostPct: 125, condition: { kind: "perfect_only" }, greatOrBelow: "half" },
  ]);
  assert.deepEqual(convertedById.get(84).timedEffects, [
    { kind: "score_up", boostPct: 130, condition: { kind: "perfect_only" }, unificationBonus: { condition: "same_attribute", attribute: "happy", boostPct: 145 } },
  ]);
});
