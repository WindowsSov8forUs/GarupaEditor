#!/usr/bin/env node
// Version and release-note helpers for the release workflows (.github/workflows). The repository's version is the
// next one planned, set by hand (`npm run set-version 0.5.0`); betas are numbered after it (none while it is still
// the last release's), and a release promotes a beta. The workflows write the tag's version into the checked-out
// files before building; nothing is committed.
//
//   node scripts/release.mjs set <version>            write the version into package.json, package-lock.json,
//                                                    src-tauri/Cargo.toml, src-tauri/Cargo.lock, tauri.conf.json
//   node scripts/release.mjs wix <version>            write the MSI's numeric version into tauri.conf.json
//   node scripts/release.mjs updater-config <version> make the build's updater artifacts (signed installers) and
//                                                    point its updater at the manifest of its channel
//   node scripts/release.mjs manifest <release.json> <sig dir>   the updater manifest of a published release
//   node scripts/release.mjs frontend-files <dist>    write <dist>/garupa-files.json: each built file's SHA-256 and
//                                                    size (the embedded front end's list, see frontend_update.rs)
//   node scripts/release.mjs frontend-manifest <dist> <version> <backend> <notes file>   the front-end update manifest
//   node scripts/release.mjs newer <a> <b>            whether version <a> is newer than <b> (true / false)
//   node scripts/release.mjs next-beta <planned>      the next X.Y.Z-beta.N from the repository's tags (empty
//                                                    while <planned> is not past the last release)
//   node scripts/release.mjs last-release             the newest release (no pre-release part) among the tags
//   node scripts/release.mjs pr-notes                 the PR body's 更新日志 section (env PR_BODY, PR_TITLE)
//   node scripts/release.mjs changelog <version>      a release's notes from root CHANGELOG.md
//   node scripts/release.mjs batch                    a beta for the PRs merged since the last published one
//                                                    (one PR per line on stdin: {number, title, body, labels})
// With GitHub's release list on stdin (a JSON array, or one release per line):
//   node scripts/release.mjs pending                  the betas waiting for their release, oldest version first
//   node scripts/release.mjs outdated <version>       the pre-releases a release of <version> makes outdated

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { notesOf } from "../src/app/releaseNotes.mjs";
export { notesOf, wrapNotes } from "../src/app/releaseNotes.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

export function parseVersion(text) {
  const match = SEMVER.exec(String(text).replace(/^v/, ""));
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".").map(part => (/^\d+$/.test(part) ? Number(part) : part)) : [] };
}

function requireVersion(text) {
  const version = parseVersion(text);
  if (!version) throw new Error(`not a version: ${text}`);
  return version;
}

/** Semantic version order: negative when `a` is older than `b`. */
export function compareVersions(a, b) {
  const left = requireVersion(a), right = requireVersion(b);
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index] - right.core[index];
  }
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
  for (let index = 0; index < Math.min(left.pre.length, right.pre.length); index += 1) {
    const x = left.pre[index], y = right.pre[index];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return left.pre.length - right.pre.length;
}

const coreOf = version => requireVersion(version).core.join(".");
const isRelease = version => requireVersion(version).pre.length === 0;

/** The newest release among `versions` (no pre-release part), or 0.0.0. */
export function lastRelease(versions) {
  return versions.filter(isRelease).sort(compareVersions).at(-1) ?? "0.0.0";
}

/**
 * The next beta of the planned version (the repository's, a pre-release part ignored), numbered after the betas it
 * already has; null while the planned version is not past the last release (the next one not decided yet).
 */
export function nextBeta(versions, planned) {
  const target = coreOf(planned);
  if (compareVersions(target, lastRelease(versions)) <= 0) return null;
  const numbers = versions.map(version => requireVersion(version))
    .filter(version => version.core.join(".") === target && version.pre[0] === "beta" && typeof version.pre[1] === "number")
    .map(version => version.pre[1]);
  return `${target}-beta.${Math.max(0, ...numbers) + 1}`;
}

const published = releases => releases.filter(release => !release.draft && parseVersion(release.tag_name))
  .map(release => ({ ...release, version: release.tag_name.replace(/^v/, "") }));

/**
 * The versions whose published betas wait for a release, oldest first, each with its newest beta: those past the
 * last release that have no release of their own.
 */
export function pendingBetas(releases) {
  const list = published(releases), versions = list.map(release => release.version);
  const last = lastRelease(versions), released = new Set(versions.filter(isRelease));
  const newest = new Map();
  for (const { version, tag_name: tag } of list) {
    if (isRelease(version) || compareVersions(version, last) <= 0 || released.has(coreOf(version))) continue;
    const core = coreOf(version), current = newest.get(core);
    if (!current || compareVersions(version, current.version) > 0) newest.set(core, { version, tag, core });
  }
  return [...newest.values()].sort((a, b) => compareVersions(a.core, b.core))
    .map(({ core, tag }) => ({ version: core, tag }));
}

/** The pre-releases (drafts too) a release of `version` makes outdated: those since the last release before it. */
export function outdatedPrereleases(releases, version) {
  const tags = releases.filter(release => parseVersion(release.tag_name));
  const since = lastRelease(tags.map(release => release.tag_name.replace(/^v/, "")).filter(tag => compareVersions(tag, version) < 0));
  return tags.filter(release => {
    const tag = release.tag_name.replace(/^v/, "");
    return !isRelease(tag) && compareVersions(tag, since) > 0 && compareVersions(tag, version) < 0;
  }).map(release => ({ tag: release.tag_name, id: release.id }));
}

/** The MSI's version, numeric only: a pre-release's trailing number as the fourth part (not compared by Windows). */
export function wixVersion(version) {
  const { core, pre } = requireVersion(version);
  const last = pre.at(-1);
  return typeof last === "number" && last <= 65535 ? `${core.join(".")}.${last}` : core.join(".");
}

/** The PR body's 更新日志 section (to the next heading of its level or above); the title when it has none. */
export function prNotes(body, title) {
  const lines = String(body ?? "").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex(line => /^#{1,3}\s*更新日志\s*$/.test(line.trim()));
  if (start >= 0) {
    const level = /^#+/.exec(lines[start].trim())[0].length;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(line => { const heading = /^(#+)\s/.exec(line.trim()); return heading && heading[1].length <= level; });
    const section = (end < 0 ? rest : rest.slice(0, end)).join("\n")
      .replace(/<!--[\s\S]*?-->/g, "").split("\n").filter(line => !/^\s*[-*]\s*$/.test(line)).join("\n").trim();
    if (section) return section;
  }
  return `- ${String(title ?? "").trim()}`;
}

/**
 * A beta for the pull requests merged since the last published release or beta, oldest first (merges close together
 * make one beta: the later run cancels the earlier). PRs labelled `skip-release` add nothing; the batch is released when
 * any other is in it.
 */
export function batch(prs) {
  const counted = prs.filter(pr => !(pr.labels ?? []).includes("skip-release"));
  return {
    release: counted.length > 0,
    notes: counted.map(pr => prNotes(pr.body, pr.title)).join("\n"),
    numbers: counted.map(pr => pr.number),
  };
}

const CHANGELOG_GROUPS = new Set(["新增", "改进", "修复"]);

/** Extract and validate a stable release's notes section from CHANGELOG.md text. */
export function changelogNotes(text, version) {
  const normalizedVersion = String(version ?? "").trim().replace(/^v/, "");
  requireVersion(normalizedVersion);
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const escaped = normalizedVersion.replace(/\./g, "\\.");
  const headerRe = new RegExp(`^##\\s+v?${escaped}\\s*$`);
  const start = lines.findIndex(line => headerRe.test(line));
  if (start < 0) {
    throw new Error(`CHANGELOG.md 中未找到版本 ${normalizedVersion} 的更新日志小节`);
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => /^#{1,2}\s/.test(line));
  const sectionLines = end < 0 ? rest : rest.slice(0, end);

  const groups = [];
  const seen = new Set();
  let current = null;
  for (const line of sectionLines) {
    if (line.trim().length === 0) continue;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading) {
      const group = heading[1].trim();
      if (!CHANGELOG_GROUPS.has(group)) {
        throw new Error(`版本 ${normalizedVersion} 的更新日志存在不支持的分组标题：${line}`);
      }
      if (seen.has(group)) {
        throw new Error(`版本 ${normalizedVersion} 的更新日志存在重复分组：${group}`);
      }
      seen.add(group);
      current = { group, items: [] };
      groups.push(current);
      continue;
    }
    const bullet = /^-\s+(.+)$/.exec(line);
    if (bullet) {
      if (!current) {
        throw new Error(`版本 ${normalizedVersion} 的更新日志存在未归入分组的条目：${line}`);
      }
      current.items.push(`- ${bullet[1].trim()}`);
      continue;
    }
    throw new Error(`版本 ${normalizedVersion} 的更新日志格式不合法：${line}`);
  }
  if (groups.length === 0) {
    throw new Error(`版本 ${normalizedVersion} 的更新日志小节为空`);
  }
  for (const { group, items } of groups) {
    if (items.length === 0) {
      throw new Error(`版本 ${normalizedVersion} 的更新日志分组「${group}」下没有条目`);
    }
  }
  return groups.map(({ group, items }) => `### ${group}\n\n${items.join("\n")}`).join("\n\n");
}

function repositoryTags() {
  return execFileSync("git", ["tag", "--list", "v*"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").map(tag => tag.trim().replace(/^v/, "")).filter(tag => parseVersion(tag));
}

function replaceOnce(path, pattern, replacement) {
  const file = `${ROOT}/${path}`, text = readFileSync(file, "utf8");
  const matches = text.match(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`)) ?? [];
  if (matches.length !== 1) throw new Error(`${path}: expected one version line, found ${matches.length}`);
  writeFileSync(file, text.replace(pattern, replacement));
}

/** Writes `version` where the build reads it; only the version lines change, the files keep their layout. */
export function setVersion(version) {
  requireVersion(version);
  replaceOnce("package.json", /^(  "version": )"[^"]*"/m, `$1"${version}"`);
  const lockFile = `${ROOT}/package-lock.json`, lock = JSON.parse(readFileSync(lockFile, "utf8"));
  if (typeof lock.version !== "string" || typeof lock.packages?.[""]?.version !== "string") {
    throw new Error("package-lock.json: no version");
  }
  writeFileSync(lockFile, readFileSync(lockFile, "utf8")
    .replace(/^(  "version": )"[^"]*"/m, `$1"${version}"`)
    .replace(/^(    "": \{\n(?:      .*\n)*?      "version": )"[^"]*"/m, `$1"${version}"`));
  if (JSON.parse(readFileSync(lockFile, "utf8")).packages[""].version !== version) throw new Error("package-lock.json: not written");
  replaceOnce("src-tauri/Cargo.toml", /^(\[package\]\n(?:.*\n)*?version = )"[^"]*"/m, `$1"${version}"`);
  replaceOnce("src-tauri/Cargo.lock", /^(name = "garupa-editor"\nversion = )"[^"]*"/m, `$1"${version}"`);
  replaceOnce("src-tauri/tauri.conf.json", /^(  "version": )"[^"]*"/m, `$1"${version}"`);
}

/** The MSI takes only numbers: its version is set apart from the application's (which keeps the whole of it). */
export function setWixVersion(version) {
  const file = `${ROOT}/src-tauri/tauri.conf.json`, config = JSON.parse(readFileSync(file, "utf8"));
  config.bundle.windows.wix = { ...config.bundle.windows.wix, version: wixVersion(version) };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

/** GitHub's release list on stdin: one JSON array, or one release per line (`gh api --paginate --jq '.[]'`). */
/** Where the updater manifests live: assets of the release `updater` (betas follow beta.json, releases stable.json). */
export const UPDATER_MANIFEST_BASE = "https://github.com/WindowsSov8forUs/GarupaEditor/releases/download/updater";

/** The manifests a published version goes into: a release into both (it is newer than its betas), a beta into beta. */
export const manifestChannels = version => (isRelease(version) ? ["stable", "beta"] : ["beta"]);

/** The build's updater: signed installers made, and the manifest of its channel followed. */
export function setUpdaterConfig(version) {
  const file = `${ROOT}/src-tauri/tauri.conf.json`, config = JSON.parse(readFileSync(file, "utf8"));
  config.bundle.createUpdaterArtifacts = true;
  config.plugins.updater.endpoints = [`${UPDATER_MANIFEST_BASE}/${isRelease(version) ? "stable" : "beta"}.json`];
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

/** The release assets the updater installs, by the platform keys tauri-plugin-updater looks up. */
const UPDATER_ASSETS = [
  { suffix: "_windows_x64-setup.exe", keys: ["windows-x86_64-nsis", "windows-x86_64"] },
  { suffix: "_windows_x64.msi", keys: ["windows-x86_64-msi"] },
  { suffix: "_windows_arm64-setup.exe", keys: ["windows-aarch64-nsis", "windows-aarch64"] },
  { suffix: "_windows_arm64.msi", keys: ["windows-aarch64-msi"] },
  { suffix: "_darwin_x64.app.tar.gz", keys: ["darwin-x86_64-app", "darwin-x86_64"] },
  { suffix: "_darwin_aarch64.app.tar.gz", keys: ["darwin-aarch64-app", "darwin-aarch64"] },
];

/**
 * The updater manifest of a release (GitHub's release object): each installer that has its signature (`<asset>.sig`,
 * its text in `signatures`) under its platform keys. A platform without a signed installer is left out.
 */
export function updaterManifest(release, signatures) {
  const version = release.tag_name.replace(/^v/, "");
  const platforms = {};
  for (const { suffix, keys } of UPDATER_ASSETS) {
    const asset = release.assets.find(item => item.name.endsWith(suffix));
    const signature = asset && signatures[`${asset.name}.sig`];
    if (!asset || !signature) continue;
    for (const key of keys) platforms[key] = { url: asset.browser_download_url, signature: signature.trim() };
  }
  return { version, notes: notesOf(release.body, true), pub_date: release.published_at, platforms };
}

export const FRONTEND_FILE_LIST = "garupa-files.json";

/** Each file under `directory` (but the list itself) by its served path ("/assets/x.js"): SHA-256 and size. */
export function frontendFiles(directory) {
  const files = {};
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      const key = `/${relative(directory, path).split(sep).join("/")}`;
      if (key === `/${FRONTEND_FILE_LIST}`) continue;
      files[key] = { sha256: createHash("sha256").update(readFileSync(path)).digest("hex"), size: statSync(path).size };
    }
  };
  walk(directory);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The manifest of a front-end update: the version, the back end it needs (its fingerprint) and its files. */
export function frontendManifest(files, version, backend, notes = "") {
  requireVersion(version);
  if (!/^[0-9a-f]{40,64}$/.test(backend)) throw new Error(`not a back-end fingerprint: ${backend}`);
  return { version, backend, notes, files };
}

function readReleases() {
  const text = readFileSync(0, "utf8").trim();
  if (!text) return [];
  if (text.startsWith("[")) return JSON.parse(text);
  return text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, argument] = process.argv.slice(2);
  const out = text => process.stdout.write(`${text}\n`);
  switch (command) {
    case "set": setVersion(String(argument ?? "").replace(/^v/, "")); break;
    case "wix": setWixVersion(String(argument ?? "").replace(/^v/, "")); break;
    case "next-beta": out(nextBeta(repositoryTags(), String(argument ?? "0.0.0").replace(/^v/, "")) ?? ""); break;
    case "last-release": out(lastRelease(repositoryTags())); break;
    case "pending": out(JSON.stringify(pendingBetas(readReleases()))); break;
    case "outdated": for (const { tag, id } of outdatedPrereleases(readReleases(), String(argument).replace(/^v/, ""))) out(`${tag} ${id}`); break;
    case "pr-notes": out(prNotes(process.env.PR_BODY, process.env.PR_TITLE)); break;
    case "batch": out(JSON.stringify(batch(readReleases()))); break;
    case "updater-config": setUpdaterConfig(String(argument ?? "").replace(/^v/, "")); break;
    case "manifest": {
      const release = JSON.parse(readFileSync(argument, "utf8")), directory = process.argv[4];
      const signatures = Object.fromEntries(release.assets.filter(item => existsSync(`${directory}/${item.name}.sig`))
        .map(item => [`${item.name}.sig`, readFileSync(`${directory}/${item.name}.sig`, "utf8")]));
      out(JSON.stringify(updaterManifest(release, signatures), null, 2));
      break;
    }
    case "frontend-files": writeFileSync(join(argument, FRONTEND_FILE_LIST), `${JSON.stringify(frontendFiles(argument))}\n`); break;
    case "frontend-manifest": {
      const [, , , dist, version, backend, notesFile] = process.argv;
      const notes = notesFile && existsSync(notesFile) ? readFileSync(notesFile, "utf8").trim() : "";
      out(JSON.stringify(frontendManifest(frontendFiles(dist), String(version).replace(/^v/, ""), backend, notes)));
      break;
    }
    case "newer": out(String(compareVersions(String(argument).replace(/^v/, ""), String(process.argv[4]).replace(/^v/, "")) > 0)); break;
    case "changelog": {
      try {
        const file = join(ROOT, "CHANGELOG.md");
        if (!existsSync(file)) throw new Error("未找到根目录 CHANGELOG.md");
        out(changelogNotes(readFileSync(file, "utf8"), argument));
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
      break;
    }
    default:
      process.stderr.write("usage: release.mjs set|wix|next-beta|last-release|pr-notes|changelog|batch|pending|outdated …\n");
      process.exit(2);
  }
}
