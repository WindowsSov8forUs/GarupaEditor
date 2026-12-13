/*
 * 检查更新: the newest release of the project on GitHub, compared with the running version. A pre-release build is
 * offered pre-releases and releases; a release build only releases.
 */

import { UserFacingError } from "../services/userFacingError";
import { notesOf } from "./releaseNotes.mjs";

export const PROJECT_REPOSITORY_URL = "https://github.com/WindowsSov8forUs/GarupaEditor";
const RELEASES_API = "https://api.github.com/repos/WindowsSov8forUs/GarupaEditor/releases";

export type ReleaseInfo = { version: string; url: string; publishedAt: string; notes: string };

type Version = { core: number[]; pre: (number | string)[] };

function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(text.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".").map(part => (/^\d+$/.test(part) ? Number(part) : part)) : [],
  };
}

/** Whether `version` is a pre-release (it has a `-…` part, e.g. 0.4.0-alpha.10). */
export function isPrereleaseVersion(version: string): boolean {
  return (parseVersion(version)?.pre.length ?? 0) > 0;
}

/** Semantic version order: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) return a.localeCompare(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return difference;
  }
  // A release is newer than any of its pre-releases.
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
  for (let index = 0; index < Math.min(left.pre.length, right.pre.length); index += 1) {
    const x = left.pre[index]!, y = right.pre[index]!;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return left.pre.length - right.pre.length;
}

/** A failed update check; its message is written for the user. */
export class UpdateCheckError extends UserFacingError {}

export async function checkForUpdate(current: string, signal?: AbortSignal): Promise<ReleaseInfo | null> {
  // A long run of betas can push the latest stable release off the first page.
  const includePrereleases = isPrereleaseVersion(current);
  const url = includePrereleases ? `${RELEASES_API}?per_page=20` : `${RELEASES_API}/latest`;
  let response: Response;
  try {
    response = await fetch(url, { signal, cache: "no-store", headers: { Accept: "application/vnd.github+json" } });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new UpdateCheckError("无法连接 GitHub", cause);
  }
  if (response.status === 403 || response.status === 429) throw new UpdateCheckError("GitHub 请求受限，请稍后再试");
  if (!response.ok) throw new UpdateCheckError(`GitHub 服务异常（HTTP ${response.status}）`);
  let releases: { tag_name?: string; html_url?: string; published_at?: string; body?: string;
    draft?: boolean; prerelease?: boolean }[];
  try {
    const result = await response.json();
    releases = includePrereleases ? result : [result];
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new UpdateCheckError("更新信息格式异常，请稍后再试", cause);
  }
  if (!Array.isArray(releases)) throw new UpdateCheckError("更新信息格式异常，请稍后再试");
  let latest: ReleaseInfo | null = null;
  for (const release of releases) {
    if (!release || release.draft || typeof release.tag_name !== "string" || !parseVersion(release.tag_name)) continue;
    if (!includePrereleases && (release.prerelease === true || isPrereleaseVersion(release.tag_name))) continue;
    const version = release.tag_name.replace(/^v/, "");
    if (!latest || compareVersions(version, latest.version) > 0) {
      latest = { version, url: release.html_url ?? `${PROJECT_REPOSITORY_URL}/releases/tag/v${version}`,
        publishedAt: release.published_at ?? "", notes: notesOf(release.body, true) };
    }
  }
  if (!latest) throw new UpdateCheckError("未能从 GitHub 获取版本信息，请稍后重试");
  return compareVersions(latest.version, current) > 0 ? latest : null;
}

/** A release's publication date as YYYY-MM-DD (local time); empty when unknown. */
export function releaseDate(publishedAt: string): string {
  const date = new Date(publishedAt);
  if (!publishedAt || Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Opens `url` in the system browser (the WebView's own window outside the app). */
export async function openExternalUrl(url: string): Promise<void> {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
