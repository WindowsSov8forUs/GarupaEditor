import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { ApplicationResourceManager } = await vite.ssrLoadModule("/src/resources/applicationResourceManager.ts");
const { MemoryApplicationResourceBackend } = await vite.ssrLoadModule("/src/resources/memoryResourceBackend.ts");

const regions = ["jp", "cn", "tw", "en"];
function master(server, revision = 1) {
  const musicId = regions.indexOf(server) + 1;
  return {
    masterMusicList: { entries: [{ musicId, musicTitle: server + revision, bandId: 1, bgmId: "bgm" + musicId,
      bgmFile: "audio", jacketImage: "cover", seq: musicId, publishedAt: 1, musicDataType: "normal", tag: "normal" }] },
    masterMusicDifficultyList: { entries: [{ musicId, difficulty: "expert", playLevel: 24 }] },
    masterBandMap: { entries: { 1: { bandId: 1, bandName: "Band" } } },
    masterMusicLargeCategoryDataMap: { entries: {} }, masterMusicMediumCategoryDataMap: { entries: {} },
    masterMusicCategoryInfoMap: { entries: {} }, masterMusicCategorySetMap: { entries: {} },
    masterMusicCategoryInfoTargets: { musicCategoryIdList: [] },
    masterMusicVideoListMap: { entries: {} }, masterMusicJacketMap: { entries: {} },
    masterMusicVideo3dMap: { entries: {} }, masterMusicVideo3dIdListMap: { entries: {} },
  };
}

// Exercise the real region decoders' output checks, resource installation, cache reads and merge.
// Each manager starts a fresh application against the same persistent records.
let instance = 0;
async function launch(backend) {
  const library = await vite.ssrLoadModule("/src/services/officialMusicLibrary.ts?launch=" + ++instance);
  const manager = new ApplicationResourceManager(backend, {});
  await manager.initialize();
  await library.restoreCachedOfficialMusic(manager);
  return { library, enter: () => library.ensureOfficialMusicLibrary(manager) };
}

function network(t) {
  const calls = [];
  const state = { calls, revision: 1, offline: new Set(), obsolete: new Set(), delay: null };
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => {
    const { server, clientVersion, dataVersion, url } = args;
    if (command === "bestdori_fetch_json_conditional") {
      calls.push(url);
      return { status: "fetched", etag: "v1", body: url.includes("_info") ? { musicjacket: {}, musicscore: {}, sound: {} } : {} };
    }
    if (command === "official_store_version") return "1.0";
    assert.equal(command, "official_music_request");
    calls.push(server + (dataVersion ? "/master" : "/version"));
    if (server === "tw" && state.delay) await state.delay;
    if (state.offline.has(server)) throw new Error("offline");
    return dataVersion ? master(server, state.revision) : {
      appStatus: "available", clientStatus: state.obsolete.has(server) ? "obsolete" : "latest", clientVersion,
      masterDataVersion: String(state.revision), dataVersion: "1.0",
    };
  } } };
  t.after(() => { delete globalThis.window; });
  return state;
}

const titles = result => result.songs.map(song => song.title).sort();

test("only a failed region falls back to its own cache; retry reuses the other three updates", async t => {
  const net = network(t);
  const backend = new MemoryApplicationResourceBackend();
  const initial = await launch(backend);
  assert.deepEqual(titles(await initial.enter()), ["cn1", "en1", "jp1", "tw1"]);
  const next = await launch(backend);
  net.revision = 2;
  net.offline.add("tw");
  const partial = await next.enter();
  assert.deepEqual(titles(partial), ["cn2", "en2", "jp2", "tw1"]);
  assert.ok(partial.error);
  net.calls.length = 0;
  net.offline.clear();
  const recovered = await next.enter();
  assert.deepEqual(titles(recovered), ["cn2", "en2", "jp2", "tw2"]);
  assert.equal(recovered.error, "");
  assert.deepEqual(net.calls, ["tw/version", "tw/master"]);
  net.calls.length = 0;
  await next.enter();
  assert.deepEqual(net.calls, []);
});

test("a slow failing region does not block other downloads or publish a partial list before the merge", async t => {
  const net = network(t);
  const { library, enter } = await launch(new MemoryApplicationResourceBackend());
  let release;
  net.delay = new Promise(resolve => { release = resolve; });
  net.offline.add("tw");
  const loading = enter();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(net.calls.filter(c => c.endsWith("/version")).sort(), ["cn/version", "en/version", "jp/version", "tw/version"]);
  assert.equal(library.getOfficialMusicLibrary().songs.length, 0);
  release();
  const first = await loading;
  assert.deepEqual(titles(first), ["cn1", "en1", "jp1"]);
  assert.equal(first.metadata.masters.tw, undefined);
  net.calls.length = 0;
  net.offline.clear();
  assert.deepEqual(titles(await enter()), ["cn1", "en1", "jp1", "tw1"]);
  assert.deepEqual(net.calls, ["tw/version", "tw/master"]);
});

test("all servers unavailable can recover on entry, and obsolete clients keep retrying", async t => {
  const net = network(t);
  net.offline = new Set(regions);
  const { library, enter } = await launch(new MemoryApplicationResourceBackend());
  assert.deepEqual(titles(await enter()), []);
  assert.equal(library.getOfficialMusicLibraryState(), "error");
  net.offline.clear();
  net.obsolete.add("tw");
  assert.deepEqual(titles(await enter()), ["cn1", "en1", "jp1"]);
  net.obsolete.clear();
  net.calls.length = 0;
  assert.deepEqual(titles(await enter()), ["cn1", "en1", "jp1", "tw1"]);
  assert.deepEqual(net.calls, ["tw/version", "tw/master"]);
});

test("opening during startup waits for the existing refresh, including its failed regions", async t => {
  const net = network(t);
  const backend = new MemoryApplicationResourceBackend();
  await (await launch(backend)).enter();
  const { library, enter } = await launch(backend);
  net.calls.length = 0;
  net.offline.add("tw");
  let release;
  net.delay = new Promise(resolve => { release = resolve; });
  assert.ok(library.refreshCachedOfficialMusicInBackground());
  let opened = false;
  const opening = enter().then(result => { opened = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(net.calls.includes("tw/version"));
  assert.equal(opened, false);
  release();
  const result = await opening;
  assert.ok(result.error);
  assert.equal(result.songs.length, 4);
  assert.equal(net.calls.filter(name => name === "tw/version").length, 1);
});
