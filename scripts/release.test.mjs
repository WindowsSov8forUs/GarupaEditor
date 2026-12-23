// node --test scripts/release.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  batch, changelogNotes, compareVersions, frontendFiles, frontendManifest, manifestChannels, updaterManifest, lastRelease, nextBeta, outdatedPrereleases, pendingBetas, prNotes,
  wixVersion, wrapNotes,
} from "./release.mjs";

const TAGS = ["0.3.0", "0.4.0-alpha.9", "0.4.0-alpha.10", "0.4.0-rc.7", "0.4.0"];

test("versions order as SemVer", () => {
  assert.ok(compareVersions("0.4.0-alpha.10", "0.4.0-alpha.9") > 0);
  assert.ok(compareVersions("0.4.0", "0.4.0-rc.7") > 0);
  assert.ok(compareVersions("0.4.1-beta.2", "0.4.1-beta.10") < 0);
  assert.equal(lastRelease(TAGS), "0.4.0");
  assert.equal(lastRelease(["0.1.0-beta.1"]), "0.0.0");
});

test("betas are numbered after the planned version", () => {
  assert.equal(nextBeta(TAGS, "0.4.1"), "0.4.1-beta.1");
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1-beta.2"], "0.4.1"), "0.4.1-beta.3");
  // Planned on: 0.5.0 starts its own numbers, 0.4.1's stay as they are.
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1-beta.2"], "0.5.0"), "0.5.0-beta.1");
  assert.equal(nextBeta(TAGS, "1.0.0-dev"), "1.0.0-beta.1");
  // The next version not decided yet (still the last release's): no beta.
  assert.equal(nextBeta(TAGS, "0.4.0"), null);
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1"], "0.4.1"), null);
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1"], "0.5.0"), "0.5.0-beta.1");
});

const release = (tag, extra = {}) => ({ tag_name: `v${tag}`, id: tag, draft: false, body: "自动构建", ...extra });

test("the betas waiting for a release, oldest version first", () => {
  const releases = [release("0.4.0"), release("0.4.0-rc.7"), release("0.4.1-beta.1"), release("0.4.1-beta.3"),
    release("0.4.1-beta.2"), release("0.5.0-beta.1"), release("0.5.0-beta.2", { draft: true })];
  assert.deepEqual(pendingBetas(releases), [{ version: "0.4.1", tag: "v0.4.1-beta.3" }, { version: "0.5.0", tag: "v0.5.0-beta.1" }]);
  assert.deepEqual(pendingBetas([...releases, release("0.4.1")]), [{ version: "0.5.0", tag: "v0.5.0-beta.1" }]);
  assert.deepEqual(pendingBetas([release("0.4.0")]), []);
});

test("a release makes its round's pre-releases outdated", () => {
  const releases = [release("0.4.0"), release("0.4.0-rc.7"), release("0.4.1-beta.1"), release("0.4.1-beta.2", { draft: true }),
    release("0.5.0-beta.1")];
  assert.deepEqual(outdatedPrereleases(releases, "0.4.1").map(({ tag }) => tag), ["v0.4.1-beta.1", "v0.4.1-beta.2"]);
  assert.deepEqual(outdatedPrereleases(releases, "0.5.0").map(({ tag }) => tag), ["v0.4.1-beta.1", "v0.4.1-beta.2", "v0.5.0-beta.1"]);
  assert.deepEqual(outdatedPrereleases([...releases, release("0.4.1")], "0.5.0").map(({ tag }) => tag), ["v0.5.0-beta.1"]);
});

test("the MSI version keeps only numbers", () => {
  assert.equal(wixVersion("0.4.1-beta.3"), "0.4.1.3");
  assert.equal(wixVersion("0.4.1"), "0.4.1");
  assert.equal(wixVersion("0.4.0-rc"), "0.4.0");
});

test("PR notes come from the 更新日志 section", () => {
  const body = "说明\n\n## 更新日志\n<!-- 写给用户 -->\n- 修复 A\n- 新增 B\n\n## 测试\n- 跑过";
  assert.equal(prNotes(body, "fix: x"), "- 修复 A\n- 新增 B");
  assert.equal(prNotes("## 更新日志\r\n\r\n- 只有一条\r\n", "t"), "- 只有一条");
  assert.equal(prNotes("没有这一节", "fix: 标题"), "- fix: 标题");
  assert.equal(prNotes("## 更新日志\n<!-- 空 -->\n## 测试", "fix: 标题"), "- fix: 标题");
  assert.equal(prNotes(null, "t"), "- t");
  // The template's empty bullet left as it is.
  assert.equal(prNotes("## 更新日志\n\n- \n\n## 说明\n", "fix: 标题"), "- fix: 标题");
});

test("stable release notes come from CHANGELOG.md with strict group and bullet validation", () => {
  const sample = [
    "# 更新日志",
    "",
    "## 0.6.0",
    "<!-- 注释 -->",
    "### 新增",
    "- 第一条",
    "- 第二条",
    "",
    "### 改进",
    "- 改进项",
    "",
    "## 0.5.0",
    "### 修复",
    "- 旧版本条目",
    "",
    "# 附录",
    "- 不应混入",
  ].join("\n");
  const expected = "### 新增\n\n- 第一条\n- 第二条\n\n### 改进\n\n- 改进项";
  assert.equal(changelogNotes(sample, "0.6.0"), expected);
  assert.equal(changelogNotes(sample, "v0.6.0"), expected);
  assert.equal(changelogNotes(sample.replace(/\n/g, "\r\n"), "0.6.0"), expected);

  assert.throws(() => changelogNotes(sample, "0.7.0"), /未找到版本/);
  assert.throws(() => changelogNotes("## 0.6.0\n<!-- 空 -->\n## 0.5.0\n", "0.6.0"), /为空/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 修复\n", "0.6.0"), /没有条目/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 新增\n- 好\n### 修复\n", "0.6.0"), /没有条目/);
  assert.throws(() => changelogNotes("## 0.6.0\n- 裸条目\n", "0.6.0"), /未归入分组/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 新增\n- \n", "0.6.0"), /格式不合法/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 新增\n- 父\n  - 子\n", "0.6.0"), /格式不合法/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 其他\n- 条目\n", "0.6.0"), /不支持的分组标题/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 新增\n- A\n### 新增\n- B\n", "0.6.0"), /重复分组/);
  assert.throws(() => changelogNotes("## 0.6.0\n### 新增\n#### 子标题\n- A\n", "0.6.0"), /格式不合法/);

  const realChangelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const realVersions = [...realChangelog.replace(/\r\n?/g, "\n").matchAll(/^##\s+v?(\S+)\s*$/gm)].map(match => match[1]);
  assert.ok(realVersions.length > 0);
  for (const version of realVersions) {
    assert.ok(changelogNotes(realChangelog, version));
  }
});

test("PRs merged close together make one beta", () => {
  const pr = (number, labels = [], body = `## 更新日志\n- 改动 ${number}`) => ({ number, title: `PR ${number}`, body, labels });
  assert.deepEqual(batch([pr(1), pr(2)]), { release: true, notes: "- 改动 1\n- 改动 2", numbers: [1, 2] });
  // A skip-release PR after one that was not released yet: that one is still released.
  assert.deepEqual(batch([pr(1), pr(2, ["skip-release"])]), { release: true, notes: "- 改动 1", numbers: [1] });
  assert.equal(batch([pr(3, ["skip-release"])]).release, false);
  assert.equal(batch([pr(6, [], "没有更新日志")]).notes, "- PR 6");
});

test("the updater manifest lists the signed installers by platform", () => {
  const asset = name => ({ name, browser_download_url: `https://example/${name}` });
  const release = { tag_name: "v0.4.1-beta.3", published_at: "2026-12-13T00:00:00Z", body: `${wrapNotes("- 改动")}\n\n来自 #1`,
    assets: ["GarupaEditor_0.4.1-beta.3_windows_x64-setup.exe", "GarupaEditor_0.4.1-beta.3_windows_x64.msi",
      "GarupaEditor_0.4.1-beta.3_darwin_aarch64.app.tar.gz", "GarupaEditor_0.4.1-beta.3_darwin_aarch64.dmg",
      "GarupaEditor_0.4.1-beta.3_linux_amd64.deb"].map(asset) };
  const manifest = updaterManifest(release, {
    "GarupaEditor_0.4.1-beta.3_windows_x64-setup.exe.sig": "sigA\n",
    "GarupaEditor_0.4.1-beta.3_darwin_aarch64.app.tar.gz.sig": "sigB",
  });
  assert.equal(manifest.version, "0.4.1-beta.3");
  assert.equal(manifest.notes, "- 改动");
  assert.deepEqual(Object.keys(manifest.platforms).sort(), ["darwin-aarch64", "darwin-aarch64-app", "windows-x86_64", "windows-x86_64-nsis"]);
  assert.equal(manifest.platforms["windows-x86_64"].signature, "sigA");
  assert.equal(manifest.platforms["darwin-aarch64"].url, "https://example/GarupaEditor_0.4.1-beta.3_darwin_aarch64.app.tar.gz");
  assert.deepEqual(manifestChannels("0.4.1"), ["stable", "beta"]);
  assert.deepEqual(manifestChannels("0.4.1-beta.3"), ["beta"]);
});

test("the front-end files are listed by served path with their hashes", () => {
  const dist = mkdtempSync(join(tmpdir(), "garupa-dist-"));
  try {
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "<html></html>");
    writeFileSync(join(dist, "assets", "a.js"), "abc");
    writeFileSync(join(dist, "garupa-files.json"), "{}");
    const files = frontendFiles(dist);
    assert.deepEqual(Object.keys(files), ["/assets/a.js", "/index.html"]);
    assert.deepEqual(files["/assets/a.js"], { sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", size: 3 });
    const backend = "0123456789abcdef0123456789abcdef01234567";
    assert.deepEqual(frontendManifest(files, "0.4.1-beta.4", backend).files, files);
    assert.throws(() => frontendManifest(files, "0.4.1-beta.4", "HEAD"));
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
