import assert from "node:assert/strict";
import { after, test } from "node:test";
import { scores } from "./stageCommandFixtures.mjs";
import { createServer } from "vite";

const server = await createServer({
  configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const load = path => server.ssrLoadModule(`/src/${path}.ts`);
const { captureChartProject } = await load("project/projectResources");
const { exportProjectArchive, readProjectArchive } = await load("project/projectArchive");
const { projectDraft } = await load("project/chartProject");
const { DEFAULT_METADATA, DEFAULT_SETTINGS } = await load("chartCore");

const { parseStageCommandBms } = await load("chart/bms");
const manager = {}; // No media in these archives.
const capture = stageCommands => captureChartProject(manager, {
  projectId: "stage", metadata: DEFAULT_METADATA, mediaRefs: {}, audioFileName: "", audioDurationSec: 0,
  chart: { settings: DEFAULT_SETTINGS, notes: [], slideChains: [], bpmEvents: [], timingGroups: {}, stageCommands },
});
const wave = { id: "a", beat: 8, track: "chara1", action: "wave" };
const sway = { id: "b", beat: 8, track: "psyllium", action: "move_sway" };

test("GCP preserves missing, empty and ordered stage commands across reopening and saving", async () => {
  for (const commands of [undefined, [], [wave, sway]]) {
    const saved = await capture(commands);
    const { project } = await readProjectArchive(await exportProjectArchive(manager, saved));
    const again = await captureChartProject(manager, projectDraft(project));
    assert.deepEqual(again.chart.stageCommands, commands);
    assert.equal(again.contentHash, saved.contentHash);
  }
});

test("the GCP hash includes command identity, values and same-beat order", async () => {
  const original = await capture([wave, sway]);
  for (const change of [{ id: "c" }, { beat: 7 }, { track: "chara2" }, { action: "zun" }]) {
    assert.notEqual((await capture([{ ...wave, ...change }, sway])).contentHash, original.contentHash);
  }
  assert.notEqual((await capture([sway, wave])).contentHash, original.contentHash);
});

test("invalid stage commands cannot be saved into a project", async () => {
  for (const change of [{ id: "" }, { id: "b" }, { beat: -1 }, { beat: 9 }, { track: "chara6" },
    { action: "jumpM" }, { action: "move_idle" }, { track: "music" }, { track: "psyllium" }]) {
    await assert.rejects(capture([{ ...wave, ...change }, sway]), /舞台命令/);
  }
});

function parse(text) {
  const warnings = [];
  const commands = parseStageCommandBms(text, summary => warnings.push(summary));
  assert.equal(new Set(commands.map(c => c.id)).size, commands.length);
  return { events: commands.map(c => [c.beat, c.track, c.action]), warnings };
}

test("each command file resolves its own WAV keys and subdivisions", () => {
  assert.deepEqual(parse(scores[1]).events, [
    [8, "chara2", "zun"], [8, "psyllium", "color_default"], [8, "psyllium", "move_jump"],
    [10, "chara2", "zun"], [104, "psyllium", "move_idle"], [176, "psyllium", "move_sway"],
    [256, "music", "sabi"], [336, "music", "default"],
  ]);
  assert.deepEqual(parse(scores[2]).events, [
    [224, "music", "sabi"], [336, "chara2", "zun"], [338, "chara2", "wave"],
    [396, "chara2", "zun"], [398, "chara2", "wave"], [456, "chara2", "zun"], [458, "chara2", "wave"],
  ]);
  assert.deepEqual(parse(scores[648]).events, [[184, "chara2", "zun"], [8960 / 48, "chara2", "zun"]]);
});

test("632 maps five character channels in source order and discards only the stray CC18", () => {
  const { events, warnings } = parse(scores[632]);
  const group = beat => ["chara2", "chara3", "chara4", "chara5", "chara1"].map(track => [beat, track, "zun"]);
  assert.deepEqual(events, [[264, "music", "default"], ...group(264), ...group(266)]);
  assert.equal(warnings.length, 1);
  assert.deepEqual({ ...warnings[0].invalidCharacterChannel }, { "chara_zun@18": 1 });
  assert.deepEqual(Object.keys(warnings[0]), ["invalidCharacterChannel"]);
});

test("832 keeps two actions on one track in order without warnings about their channels", () => {
  const { events, warnings } = parse(scores[832]);
  assert.deepEqual(events, [
    [4, "psyllium", "color_default"], [4, "psyllium", "move_sway"],
    ...[8, 36, 37, 38, 39].map(beat => [beat, "chara2", "zun"]),
  ]);
  assert.deepEqual(warnings, []);
});

test("one import aggregates dropped references and ignores tempo channels and unused declarations", () => {
  const { events, warnings } = parse([scores[57], "#WAV04 chara_jumpM.wav", "#WAV05 chara_jumpL.wav",
    "#WAV06 chara_zun.wav", "#00111:0404ZZ", "#00103:06", "#00108:06"].join("\n"));
  assert.deepEqual(events, []);
  assert.deepEqual(JSON.parse(JSON.stringify(warnings)), [{
    numericMusic: { music_1: 1 }, unknownName: { chara_jumpM: 2 }, missingKey: { ZZ: 1 },
  }]);
  for (const invalid of ["", "<html>missing</html>", "#WAV01 chara_zun.wav"]) {
    assert.throws(() => parse(invalid));
  }
});
