#!/usr/bin/env node
// Version and release-note helpers for the release workflows (.github/workflows). The repository's version is the
// next one planned (`npm run set-version 0.5.0` to plan another); betas are numbered after it, and a release promotes
// a beta. The workflows write the tag's version into the checked-out files before building; nothing is committed,
// except the next planned version on dev after a release.
//
//   node scripts/release.mjs set <version>            write the version into package.json, package-lock.json,
//                                                    src-tauri/Cargo.toml, src-tauri/Cargo.lock, tauri.conf.json
//   node scripts/release.mjs wix <version>            write the MSI's numeric version into tauri.conf.json
//   node scripts/release.mjs next-beta <planned>      the next X.Y.Z-beta.N from the repository's tags
//   node scripts/release.mjs last-release             the newest release (no pre-release part) among the tags
//   node scripts/release.mjs planned-after <v> <cur>  the version dev plans after releasing <v> (dev now at <cur>)
//   node scripts/release.mjs pr-notes                 the PR body's 更新日志 section (env PR_BODY, PR_TITLE)
//   node scripts/release.mjs batch                    a beta for the PRs merged since the last published one
//                                                    (one PR per line on stdin: {number, title, body, labels})
// With GitHub's release list on stdin (a JSON array, or one release per line):
//   node scripts/release.mjs pending                  the betas waiting for their release, oldest version first
//   node scripts/release.mjs release-notes <version>  a release's notes: its betas' since the last release
//   node scripts/release.mjs outdated <version>       the pre-releases a release of <version> makes outdated

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NOTES_START = "<!-- release-notes -->", NOTES_END = "<!-- /release-notes -->";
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

const nextPatch = version => { const [major, minor, patch] = requireVersion(version).core; return `${major}.${minor}.${patch + 1}`; };

/**
 * The next beta of the planned version (the repository's, a pre-release part ignored), numbered after the betas it
 * already has. A planned version not past the last release (not raised after it) is taken as its next patch.
 */
export function nextBeta(versions, planned) {
  const last = lastRelease(versions);
  let target = coreOf(planned);
  if (compareVersions(target, last) <= 0) target = nextPatch(last);
  const numbers = versions.map(version => requireVersion(version))
    .filter(version => version.core.join(".") === target && version.pre[0] === "beta" && typeof version.pre[1] === "number")
    .map(version => version.pre[1]);
  return `${target}-beta.${Math.max(0, ...numbers) + 1}`;
}

/** The next version planned after releasing `version`: its next patch, unless the repository already plans later. */
export function plannedAfter(version, current) {
  return compareVersions(coreOf(current), version) > 0 ? coreOf(current) : nextPatch(version);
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

/** The notes a release body carries between its markers. */
export function notesOf(body) {
  const text = String(body ?? "");
  const start = text.indexOf(NOTES_START), end = text.indexOf(NOTES_END);
  return start >= 0 && end > start ? text.slice(start + NOTES_START.length, end).trim() : "";
}

/**
 * A beta for the pull requests merged since the last published release or beta, oldest first (merges close together
 * make one beta: the later run cancels the earlier). PRs labelled `no-beta` add nothing; the batch is released when
 * any other is in it.
 */
export function batch(prs) {
  const counted = prs.filter(pr => !(pr.labels ?? []).includes("no-beta"));
  return {
    release: counted.length > 0,
    notes: counted.map(pr => prNotes(pr.body, pr.title)).join("\n"),
    numbers: counted.map(pr => pr.number),
  };
}

export const wrapNotes = notes => `${NOTES_START}\n${notes.trim()}\n${NOTES_END}`;

/** A release's notes: its pre-releases' since the last release before it, oldest first. */
export function releaseNotes(version, releases) {
  const tags = releases.filter(release => !release.draft && parseVersion(release.tag_name)).map(release => release.tag_name.replace(/^v/, ""));
  const since = lastRelease(tags.filter(tag => compareVersions(tag, version) < 0));
  return releases
    .filter(release => !release.draft && parseVersion(release.tag_name))
    .map(release => ({ version: release.tag_name.replace(/^v/, ""), notes: notesOf(release.body) }))
    .filter(({ version: tag, notes }) => notes && !isRelease(tag) && compareVersions(tag, since) > 0 && compareVersions(tag, version) < 0)
    .sort((a, b) => compareVersions(a.version, b.version))
    .map(({ notes }) => notes)
    .join("\n");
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
    case "next-beta": out(nextBeta(repositoryTags(), String(argument ?? "0.0.0").replace(/^v/, ""))); break;
    case "planned-after": out(plannedAfter(String(argument).replace(/^v/, ""), String(process.argv[4] ?? "0.0.0").replace(/^v/, ""))); break;
    case "last-release": out(lastRelease(repositoryTags())); break;
    case "pending": out(JSON.stringify(pendingBetas(readReleases()))); break;
    case "outdated": for (const { tag, id } of outdatedPrereleases(readReleases(), String(argument).replace(/^v/, ""))) out(`${tag} ${id}`); break;
    case "pr-notes": out(prNotes(process.env.PR_BODY, process.env.PR_TITLE)); break;
    case "batch": out(JSON.stringify(batch(readReleases()))); break;
    case "release-notes": out(releaseNotes(String(argument ?? "").replace(/^v/, ""), readReleases())); break;
    default:
      process.stderr.write("usage: release.mjs set|wix|next-beta|planned-after|last-release|pr-notes|batch|pending|release-notes|outdated …\n");
      process.exit(2);
  }
}
