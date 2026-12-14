import assert from "node:assert/strict";
import { after, test } from "node:test";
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
