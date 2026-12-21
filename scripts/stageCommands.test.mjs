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
const { projectDraft, readChartProject } = await load("project/chartProject");
const { ChartProjectionError, chartProjectionError, projectGarupaChart } = await load("project/projectChartAdapter");
const { DEFAULT_METADATA, DEFAULT_SETTINGS } = await load("chartCore");

const { stageBlockLabel } = await load("components/editor/stageLabels");
const { parseStageCommandBms } = await load("chart/bms");
const { paintStageCommands, removeRightClickedStageCommands, stageColumns, stageDimmedColumns, stageToolActions, transferStageCommands } = await load("app/stageCommandEdits");
const host = await load("simulator/host/createSimulatorEngine");
const { constructChartFromGarupaChartJson } = await load("simulator/assembly/garupaChartConstruction");
const { createOriginalLiveSettings } = await load("simulator/engine/data/originalLiveSettings");
const { createSimulatorModeIdentity } = await load("simulator/engine/data/inGameCalculatedData");
const { requireRenderFloat32 } = await load("simulator/backends/renderingValidation");
const { getOrdinaryNoteArrivalSeconds } = await load("simulator/engine/rendering/ordinaryNoteGeometry");
const { RecordingSimulatorAudioBackend } = await load("simulator/backends/recordingAudioBackend");

function ok(result) {
  assert.equal(result.status, "ok", result.boundary);
  return result.value;
}

function rehearsal(commandNotes, scene) {
  const specificSpeed = requireRenderFloat32(10);
  const originalLiveSettings = ok(createOriginalLiveSettings({
    highFrequencyMode: false, judgementAdjustValue: 0, judgementAdjustValueB: 0, mvDarkness: 0,
    longNoteLineBrightness: 80, lightModeBrightness: 80, suddenRate: 0, suddenLane: false,
    hideFastSlow: false, lightGraphicsMode: false, hideCombo: false, displayComboPosition: 4,
    syncLine: true, noteColor: false, visibleTapLaneEffect: true, allPerfectStatusDisplayMode: false,
  }));
  const engine = ok(host.createSimulatorEngine({
    chart: ok(constructChartFromGarupaChartJson([
      { type: "BPM", beat: 0, value: 120 }, { type: "Single", beat: 100, lane: 3, width: 1 },
    ], ok(getOrdinaryNoteArrivalSeconds(specificSpeed)).value)),
    runtime: { mode: createSimulatorModeIdentity("rehearsal", "auto"), specificSpeed, originalLiveSettings },
    startupDirection: { scene, commandNotes, liveStartVoiceCue: null, purpose: "initial" },
  }, { audio: new RecordingSimulatorAudioBackend(), frameRate: { requestTargetFrameRate() {} }, snapshot: () => [] }));
  ok(engine.initialize());
  for (let frame = 0; frame < 600; frame++) {
    ok(engine.step(1 / 60));
    if (ok(engine.getPlaybackState()).playable) return engine;
  }
  assert.fail("rehearsal did not start");
}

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

test("a version 2 manifest is verified with its original command ids before migration", async () => {
  // Captured with 6df5994, independent of changes to the editor defaults.
  const old = {"format": "GarupaEditor.ChartProject", "schemaVersion": 1, "semanticsVersion": 2, "projectId": "stage", "metadata": {"artist": "Unknown Artist", "bpm": 120, "charter": "Your Name", "difficulty": "EXPERT", "difficultyLevel": "26", "isFullLength": false, "mvOffsetMs": 0, "offsetMs": 0, "title": "Untitled"},
    "chart": {"bpmEvents": [], "notes": [], "settings": {"laneCount": 7, "timeSignatureDenominator": 4, "timeSignatureNumerator": 4}, "slideChains": [], "stageCommands": [{"action": "wave", "beat": 8, "id": "a", "track": "chara1"}, {"action": "move_sway", "beat": 8, "id": "b", "track": "psyllium"}], "timingGroups": {}},
    "media": {"bgm": null, "cover": null, "mv": null, "illustBackground": null}, "audioFileName": "", "audioDurationSec": 0, "contentHash": "F82D368FC7A46ADB16A942ED65D3B189446CD9D6B59741DB955C04EBC31C4CDB"};
  const migrated = await readChartProject(JSON.stringify(old));
  assert.equal(migrated.semanticsVersion, 4);
  assert.equal("charter" in migrated.metadata, false);
  assert.equal("offsetMs" in migrated.metadata, false);
  assert.deepEqual(migrated.chart.stageCommands, [wave, sway]);
  assert.deepEqual(await readChartProject(JSON.stringify(migrated)), migrated);
  old.chart.stageCommands[0].id = "changed";
  await assert.rejects(readChartProject(JSON.stringify(old)), /校验失败/);
});

test("a version 3 manifest verifies legacy charter and offsetMs before stripping them", async () => {
  // Captured with 36bfdb9, independent of changes to the editor defaults.
  const old = {"format":"GarupaEditor.ChartProject","schemaVersion":1,"semanticsVersion":3,"projectId":"stage","metadata":{"artist":"Unknown Artist","bpm":120,"charter":"Your Name","difficulty":"EXPERT","difficultyLevel":"26","isFullLength":false,"mvOffsetMs":0,"offsetMs":0,"title":"Untitled"},"chart":{"bpmEvents":[],"notes":[],"settings":{"laneCount":7,"timeSignatureDenominator":4,"timeSignatureNumerator":4},"slideChains":[],"stageCommands":[{"action":"wave","beat":8,"id":"a","track":"chara1"},{"action":"move_sway","beat":8,"id":"b","track":"psyllium"}],"timingGroups":{}},"media":{"bgm":null,"cover":null,"mv":null,"illustBackground":null},"audioFileName":"","audioDurationSec":0,"contentHash":"13DBEAF03E81C1B3EAB9FFB3FAC0C56079E8207AE9684A52DC4B2BB0CE49871E"};
  const migrated = await readChartProject(JSON.stringify(old));
  assert.equal(migrated.semanticsVersion, 4);
  assert.equal("charter" in migrated.metadata, false);
  assert.equal("offsetMs" in migrated.metadata, false);
  assert.equal(migrated.metadata.mvOffsetMs, 0);
  assert.deepEqual(await readChartProject(JSON.stringify(migrated)), migrated);
  await assert.rejects(readChartProject(JSON.stringify({ ...old, metadata: { ...old.metadata, charter: "Other" } })), /校验失败/);
  await assert.rejects(readChartProject(JSON.stringify({ ...old, metadata: { ...old.metadata, offsetMs: 10 } })), /校验失败/);
  await assert.rejects(readChartProject(JSON.stringify({ ...migrated, metadata: { ...migrated.metadata, charter: "Legacy" } })), /歌曲信息已损坏/);
  await assert.rejects(readChartProject(JSON.stringify({ ...migrated, metadata: { ...migrated.metadata, offsetMs: 0 } })), /歌曲信息已损坏/);
});

test("the GCP hash excludes command identity but covers values, mode and same-beat order", async () => {
  const original = await capture([wave, sway]);
  assert.equal((await capture([{ ...wave, id: "c" }, sway])).contentHash, original.contentHash);
  assert.notEqual((await capture(undefined)).contentHash, (await capture([])).contentHash);
  for (const change of [{ beat: 7 }, { track: "chara2" }, { action: "zun" }]) {
    assert.notEqual((await capture([{ ...wave, ...change }, sway])).contentHash, original.contentHash);
  }
  assert.notEqual((await capture([sway, wave])).contentHash, original.contentHash);
});

test("editing one member and changing a light color preserve other slots and order", () => {
  const other = { ...wave, id: "2", track: "chara2" };
  const painted = paintStageCommands([wave, other, sway], [
    { beat: 8, track: "chara2", action: "zun" }, { beat: 8, track: "psyllium", action: "color_red" },
  ]);
  const result = paintStageCommands(painted, [{ beat: 8, track: "psyllium", action: "color_blue" }]);
  assert.deepEqual(result, [wave, { ...other, action: "zun" }, sway, { ...painted[3], action: "color_blue" }]);
});

test("mixed character labels follow stage order and skip empty positions", () => {
  const items = [
    { id: "a", beat: 0, track: "chara4", action: "wave" },
    { id: "b", beat: 0, track: "chara1", action: "zun" },
  ];
  assert.equal(stageBlockLabel({ items, beat: 0, mixed: true }, false), "角色 1 摆动、角色 4 挥手，第 0 拍");
});

test("stage tools only place into compatible columns, including the two light-stick slots", () => {
  const characters = ["chara1", "chara2", "chara3", "chara4", "chara5"];
  const slots = ["all", ...characters, "psyllium", "move", "color", "music"];
  const available = action => slots.filter(slot => stageToolActions(slot, action).length);
  for (const action of ["zun", "wave"]) {
    assert.deepEqual(available(action), ["all", ...characters]);
    assert.deepEqual(stageToolActions("all", action), characters.map(track => ({ track, action })));
    assert.deepEqual(stageToolActions("chara3", action), [{ track: "chara3", action }]);
  }
  for (const [action, slot] of [["color_white", "color"], ["move_sway", "move"]]) {
    assert.deepEqual(available(action), ["psyllium", slot]);
    assert.deepEqual(stageToolActions("psyllium", action), [{ track: "psyllium", action }]);
  }
  assert.deepEqual(available("sabi"), ["music"]);
  assert.deepEqual(available("default"), ["music"]);
});

test("dragging highlights just the source slots or their folded columns", () => {
  const red = { ...sway, id: "red", action: "color_red" };
  const lights = stageColumns("psyllium");
  assert.deepEqual(stageDimmedColumns(lights, null, [red]), [true, true, false, true]);
  assert.deepEqual(stageDimmedColumns(lights, null, [sway]), [true, false, true, true]);
  assert.deepEqual(stageDimmedColumns(lights, null, [wave, sway, red]), [false, false, false, true]);
  assert.deepEqual(stageDimmedColumns(stageColumns(null), null, [sway, red]), [true, false, true]);
  assert.deepEqual(stageDimmedColumns(stageColumns("chara"), null, [wave, red]), [false, true, true, true, true, false, true]);
});

test("folded light sticks fill either missing slot and repaint only the matching command", () => {
  const red = { ...sway, id: "red", action: "color_red" };
  const paint = (score, action) => paintStageCommands(score,
    stageToolActions("psyllium", action).map(target => ({ ...target, beat: sway.beat })));
  for (const [first, second] of [[sway, red], [red, sway]]) {
    const both = paint([first], second.action);
    assert.deepEqual(both, [first, { ...second, id: both[1].id }]);
    assert.notEqual(both[1].id, first.id);
    for (const action of ["move_jump", "color_blue"]) {
      const slot = action.split("_")[0] + "_";
      assert.deepEqual(paint(both, action), both.map(note => note.action.startsWith(slot) ? { ...note, action } : note));
    }
  }
});

test("right-click removes a selected range or just the clicked folded block, preserving other tracks", () => {
  const other = { ...wave, id: "c", track: "chara2", action: "zun" };
  const later = { ...wave, id: "d", beat: 10 };
  const score = [wave, other, sway, later];
  assert.deepEqual(removeRightClickedStageCommands(score, [wave, other], new Set(["a", "c", "d"])), [sway]);
  assert.deepEqual(removeRightClickedStageCommands(score, [wave, other], new Set(["b", "d"])), [sway, later]);
  assert.deepEqual(removeRightClickedStageCommands(score, [other], new Set()), [wave, sway, later]);
});

test("overlapping moves shift a whole phrase and pasting assigns fresh ids", () => {
  const run = [wave, { ...wave, id: "next", beat: 10, action: "zun" }];
  const shifted = transferStageCommands([...run, { ...sway, beat: 12 }], run, 2, false);
  assert.deepEqual(shifted, [{ ...wave, beat: 10 }, { ...sway, beat: 12 }, { ...run[1], beat: 12 }]);
  const copied = transferStageCommands(run, run, -8, true);
  assert.deepEqual(copied.map(c => c.beat), [0, 2, 8, 10]);
  assert.equal(new Set(copied.map(c => c.id)).size, 4);
});

test("invalid stage commands cannot be saved into a project", async () => {
  for (const change of [{ id: "" }, { id: "b" }, { beat: -1 }, { beat: 9 }, { track: "chara6" },
    { action: "jumpM" }, { action: "move_idle" }, { track: "music" }, { track: "psyllium" }]) {
    await assert.rejects(capture([{ ...wave, ...change }, sway]), /指令谱数据/);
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

// Controlled 120 BPM chart. Observe the scene at the real manager's frame boundary.
test("rehearsal seeks preserve the next command group and drain one group per playable frame", t => {
  const sent = [];
  const scene = {
    publish() {}, advanceStageEffects() {}, advanceStageCharacters() {}, resetStageCharacters() {},
    reflectStageJudgements() {}, dispose() {},
    reflectStageCharacterCommand(slot, action) { sent.push([slot, action]); },
    reflectStageCommand(command) { if (command !== null) sent.push(command); },
  };
  const engine = rehearsal([
    [2, "chara3", "zun"], [2, "chara5", "wave"],
    [6, "chara4", "wave"], [20, "chara1", "zun"], [35, "chara3", "wave"],
    [38, "chara2", "zun"], [40, "chara1", "wave"], [40, "chara5", "zun"],
    [44, "chara4", "zun"], [46.1, "chara5", "wave"], [48, "chara2", "wave"],
  ].map(([beat, track, action]) => ({ absolutePosition: beat * 48, track, action })), scene);
  t.after(() => ok(engine.dispose()));
  const step = () => ok(engine.step(1 / 60));
  function advance(frames) {
    for (let i = 0; i < frames; i++) step();
  }
  function seek(seconds, groups) {
    for (let i = 0; i < seconds * 60; i++) ok(host.stepForMoveTime(engine, 1 / 60));
    ok(host.enterMoveTimeWait(engine));
    advance(30);
    assert.deepEqual(sent, []);
    ok(host.resumeFromMoveTime(engine));
    // The countdown event and PlayingNone transition precede the next playable update.
    advance(2);
    assert.deepEqual(sent, []);
    for (const group of groups) {
      step();
      assert.deepEqual(sent.splice(0), group);
    }
    step();
    assert.deepEqual(sent, []);
  }

  advance(119); // The opening already advanced the first playable frame.
  const atTwoSeconds = host.captureMoveTimeSnapshot(engine);
  assert.deepEqual(sent.splice(0), [[2, "zun"], [4, "wave"]]);
  advance(16 * 60);
  const beforeForward = [[[3, "wave"]], [[0, "zun"]], [[2, "wave"]]];
  assert.deepEqual(sent.splice(0), beforeForward.flat());

  // 18 -> 23. The two members at beat 40 must share a frame.
  // Beat 46.1 falls due while draining the backlog. It gets its own fourth frame.
  seek(5, [[[1, "zun"]], [[0, "wave"], [4, "zun"]], [[3, "zun"]], [[4, "wave"]]]);
  // 23 -> 18. Restore the 2 s snapshot and replay the 16 s return window.
  ok(host.returnToMoveTimeSnapshot(engine, atTwoSeconds));
  seek(16, beforeForward);
});

test("projectGarupaChart keeps hidden slide nodes and rejects standalone hidden notes", () => {
  const baseChart = { settings: DEFAULT_SETTINGS, bpmEvents: [], timingGroups: {} };
  const slideNotes = [
    { id: "n1", type: "single", beat: 1, lane: 3, width: 1, timingGroup: "Global" },
    { id: "n2", type: "hidden", beat: 2, lane: 4, width: 1, timingGroup: "Global" },
    { id: "n3", type: "single", beat: 3, lane: 5, width: 1, timingGroup: "Global" },
  ];
  const projected = projectGarupaChart({
    metadata: DEFAULT_METADATA,
    chart: { ...baseChart, notes: slideNotes, slideChains: [{ id: "s1", noteIds: ["n1", "n2", "n3"] }] },
  });
  const slide = projected.find(item => item.type === "Slide");
  assert.deepEqual(slide.connections.map(item => item.type), ["Single", "Hidden", "Single"]);

  const standaloneHidden = {
    metadata: DEFAULT_METADATA,
    chart: { ...baseChart, notes: [{ id: "h1", type: "hidden", beat: 1, lane: 3, width: 1, timingGroup: "Global" }], slideChains: [] },
  };
  assert.throws(
    () => projectGarupaChart(standaloneHidden),
    error => error instanceof ChartProjectionError
      && error.message.includes("第 1 拍")
      && error.message.includes("隐藏节点只能放在滑条连接中")
      && error.message.includes("请修改后再演出或导出。"),
  );
  assert.equal(chartProjectionError(standaloneHidden), "第 1 拍的音符不合法：\n隐藏节点只能放在滑条连接中。\n请修改后再演出或导出。");
});
