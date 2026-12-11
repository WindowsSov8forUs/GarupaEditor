// node --test scripts/release.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { batch, compareVersions, lastRelease, nextBeta, pendingRelease, prNotes, releaseNotes, wixVersion, wrapNotes } from "./release.mjs";

const TAGS = ["0.3.0", "0.4.0-alpha.9", "0.4.0-alpha.10", "0.4.0-rc.7", "0.4.0"];

test("versions order as SemVer", () => {
  assert.ok(compareVersions("0.4.0-alpha.10", "0.4.0-alpha.9") > 0);
  assert.ok(compareVersions("0.4.0", "0.4.0-rc.7") > 0);
  assert.ok(compareVersions("0.4.1-beta.2", "0.4.1-beta.10") < 0);
  assert.equal(lastRelease(TAGS), "0.4.0");
  assert.equal(lastRelease(["0.1.0-beta.1"]), "0.0.0");
});

test("the next beta follows the last release and the betas already made", () => {
  assert.equal(nextBeta(TAGS), "0.4.1-beta.1");
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1-beta.2"]), "0.4.1-beta.3");
  assert.equal(nextBeta(TAGS, "minor"), "0.5.0-beta.1");
  assert.equal(nextBeta(TAGS, "major"), "1.0.0-beta.1");
  // A minor beta made, an unlabelled PR after it stays on that version.
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.5.0-beta.1"]), "0.5.0-beta.2");
  // Released: the betas before the release no longer count.
  assert.equal(nextBeta([...TAGS, "0.4.1-beta.1", "0.4.1-beta.2", "0.4.1"]), "0.4.2-beta.1");
});

test("a release by hand takes the version its betas aim at", () => {
  assert.equal(pendingRelease(TAGS), null);
  assert.equal(pendingRelease([...TAGS, "0.4.1-beta.1", "0.5.0-beta.1"]), "0.5.0");
  assert.equal(pendingRelease([...TAGS, "0.4.1-beta.1", "0.4.1"]), null);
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

test("a release gathers its betas' notes since the last release", () => {
  const release = (tag, notes, extra = {}) => ({ tag_name: `v${tag}`, body: notes ? `${wrapNotes(notes)}\n\n来自 #1` : "自动构建", draft: false, ...extra });
  const releases = [
    release("0.5.0-beta.1", "- C"), release("0.4.1-beta.2", "- B"), release("0.4.1-beta.1", "- A"),
    release("0.4.0", null), release("0.4.0-rc.7", "- 旧的"), release("0.5.0-beta.2", "- 草稿", { draft: true }),
  ];
  assert.equal(releaseNotes("0.5.0", releases), "- A\n- B\n- C");
  assert.equal(releaseNotes("0.4.1", releases), "- A\n- B");
});

test("PRs merged close together make one beta", () => {
  const pr = (number, labels = [], body = `## 更新日志\n- 改动 ${number}`) => ({ number, title: `PR ${number}`, body, labels });
  assert.deepEqual(batch([pr(1), pr(2, ["minor"])]), { release: true, bump: "minor", notes: "- 改动 1\n- 改动 2", numbers: [1, 2] });
  // A no-beta PR after one that was not released yet: that one is still released.
  assert.deepEqual(batch([pr(1), pr(2, ["no-beta"])]), { release: true, bump: "patch", notes: "- 改动 1", numbers: [1] });
  assert.equal(batch([pr(3, ["no-beta"])]).release, false);
  assert.equal(batch([pr(4, ["major"]), pr(5, ["minor"])]).bump, "major");
  assert.equal(batch([pr(6, [], "没有更新日志")]).notes, "- PR 6");
});
