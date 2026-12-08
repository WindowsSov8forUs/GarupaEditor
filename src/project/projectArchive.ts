import { unzipSync, zipSync } from "fflate";
import type { ApplicationResourceManager } from "../resources/applicationResourceManager";
import { createResourceRef, ResourceFailureError, type UserMediaPurpose } from "../resources/contracts";
import { observeResourceIntegrity } from "../resources/sha256";
import { appLog } from "../logging/applicationLogger";
import { UserFacingError } from "../services/userFacingError";
import { canonicalJson, PROJECT_MEDIA_ROLES, readChartProject, type ChartProject } from "./chartProject";
import { leaseProjectMedia, rememberProjectMedia } from "./projectResources";

const mediaPath = (hash: string) => `media/${hash}`;

export async function exportProjectArchive(manager: ApplicationResourceManager, project: ChartProject): Promise<Uint8Array> {
  const lease = await leaseProjectMedia(manager, project);
  try {
    const files: Record<string, Uint8Array> = { "project.json": new TextEncoder().encode(canonicalJson(project)) };
    for (const role of PROJECT_MEDIA_ROLES) {
      const media = project.media[role]; if (!media) continue;
      const path = mediaPath(media.integrity.sha256);
      if (!files[path]) files[path] = await lease!.readBytes(role, lease!.listFiles(role)[0].logicalPath);
    }
    // Media is already compressed. Store exact bytes; fixed ZIP dates keep repeated exports reproducible.
    return zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  } finally { await lease?.release(); }
}

/**
 * The archive written by the application itself from the resource store: the manifest is the text exportProjectArchive
 * stores, and the media never enters the page. Resolves with the path written, or null when the user cancels.
 */
export async function exportProjectArchiveNatively(manager: ApplicationResourceManager, project: ChartProject,
  fileName: string, invoke: (command: string, args: Record<string, unknown>) => Promise<string | null>): Promise<string | null> {
  // The lease checks each media file against the project and keeps it from being collected meanwhile.
  const lease = await leaseProjectMedia(manager, project);
  try {
    const media = new Map<string, { resourceId: string; sha256: string; byteLength: number }>();
    for (const role of PROJECT_MEDIA_ROLES) {
      const item = project.media[role]; if (!item || media.has(item.integrity.sha256)) continue;
      media.set(item.integrity.sha256, { resourceId: item.ref.id, sha256: item.integrity.sha256, byteLength: item.integrity.byteLength });
    }
    return await invoke("export_chart_project", { fileName, manifestJson: canonicalJson(project), media: [...media.values()] });
  } finally { await lease?.release(); }
}

export async function readProjectArchive(bytes: Uint8Array): Promise<{ project: ChartProject; media: Record<string, Uint8Array> }> {
  let manifestCount = 0;
  const manifest = unzipSync(bytes, { filter: file => {
    if (file.name !== "project.json") return false;
    if (++manifestCount !== 1) throw new UserFacingError("工程文件格式损坏（清单重复）。");
    return true;
  } })["project.json"];
  if (!manifest) throw new UserFacingError("工程文件格式无效（缺少工程清单）。");
  const project = await readChartProject(new TextDecoder("utf-8", { fatal: true }).decode(manifest));
  const wanted = new Map(Object.values(project.media).flatMap(m => m ? [[mediaPath(m.integrity.sha256), m] as const] : []));
  const seen = new Set<string>();
  const media = unzipSync(bytes, { filter: file => {
    const expected = wanted.get(file.name); if (!expected) return false;
    if (seen.has(file.name) || file.originalSize !== expected.integrity.byteLength) {
      appLog("warn", "project.archive.media-mismatch", { file: file.name, size: file.originalSize, expected: expected.integrity.byteLength });
      throw new UserFacingError("工程文件中的媒体清单不匹配，文件可能已损坏。");
    }
    seen.add(file.name); return true;
  } });
  for (const [path, expected] of wanted) {
    const data = media[path];
    if (!data) {
      appLog("warn", "project.archive.media-missing", { file: path, fileName: expected.fileName });
      throw new UserFacingError("工程文件缺少媒体资源，无法完整打开。");
    }
    const hash = await observeResourceIntegrity(data);
    if (hash.status === "rejected") throw new ResourceFailureError(hash.failure);
    if (hash.value.sha256 !== expected.integrity.sha256) {
      appLog("warn", "project.archive.media-corrupt", { file: path, fileName: expected.fileName });
      throw new UserFacingError("工程文件中的媒体已损坏，无法打开。");
    }
  }
  return { project, media };
}

/** All bytes are verified before installation. The active editor is only changed by the caller after success. */
export async function importProjectArchive(manager: ApplicationResourceManager, bytes: Uint8Array): Promise<ChartProject> {
  const { project, media } = await readProjectArchive(bytes);
  for (const role of PROJECT_MEDIA_ROLES) {
    const item = project.media[role]; if (!item) continue;
    const purpose: UserMediaPurpose = role === "illustBackground" ? "illust-background" : role;
    const existingRef = createResourceRef(`workspace/current/chart-media/${purpose}/${item.integrity.sha256.toLowerCase()}`);
    if (existingRef.status === "rejected") throw new ResourceFailureError(existingRef.failure);
    const existing = await manager.verify(existingRef.value);
    if (existing.status === "accepted" && existing.value.files?.length === 1
      && existing.value.files[0].integrity.sha256 === item.integrity.sha256
      && existing.value.files[0].integrity.byteLength === item.integrity.byteLength) {
      item.ref = existingRef.value;
      continue;
    }
    const installed = await manager.importWorkspaceMedia({
      purpose,
      fileName: item.fileName, mediaType: item.mediaType, bytes: media[mediaPath(item.integrity.sha256)],
    });
    if (installed.status === "rejected") throw new ResourceFailureError(installed.failure);
    if (installed.value.files?.[0]?.integrity.sha256 !== item.integrity.sha256) {
      appLog("warn", "project.archive.media-install-mismatch", { fileName: item.fileName, sha256: item.integrity.sha256 });
      throw new UserFacingError("工程媒体导入校验失败，请重试。");
    }
    item.ref = installed.value.ref;
  }
  rememberProjectMedia(manager, project);
  return project;
}
