import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntimeEnvironment } from "../../services/bestdori/transport";
import { isMobileRuntime, saveStagedFileToDevice } from "../mobileRuntime";
import { startOperation } from "../../logging/applicationLogger";
import { UserFacingError, userFacingReason } from "../../services/userFacingError";
import type { ApplicationResourceManager } from "../../resources/applicationResourceManager";
import { captureChartProject } from "../../project/projectResources";
import type { ChartProject, ChartProjectDraft } from "../../project/chartProject";
import { sanitizeFileName } from "../../chartCore";

export function useChartProjectFiles(manager: ApplicationResourceManager, draft: ChartProjectDraft,
  restore: (project: ChartProject) => void, showDialog: (message: string, tone?: "info" | "error") => void) {
  const input = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const afterOpen = useRef<(() => void) | undefined>(undefined);
  const afterCancel = useRef<(() => void) | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const latest = useRef(draft); latest.current = draft;
  const run = async (kind: "open" | "save", action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const finish = startOperation(`project.${kind}`, { projectId: draft.projectId });
    try { await action(); finish(); }
    catch (error) {
      finish(error);
      const what = `工程${kind === "open" ? "打开" : "保存"}失败`, reason = userFacingReason(error);
      showDialog(reason === null ? `${what}。` : `${what}：\n${reason}`, "error");
    }
    finally { busyRef.current = false; setBusy(false); }
  };
  const save = () => run("save", async () => {
    const project = await captureChartProject(manager, draft);
    const { exportProjectArchive, exportProjectArchiveNatively } = await import("../../project/projectArchive");
    const fileName = `${sanitizeFileName(project.metadata.title)}.gcp`;
    if (isTauriRuntimeEnvironment()) {
      // The application writes the archive from its resource store; media bytes never enter the page.
      const path = await exportProjectArchiveNatively(manager, project, fileName, (command, args) => invoke<string | null>(command, args));
      if (path === null) return;
      if (!isMobileRuntime()) { showDialog(`工程已保存到 ${path.replace(/\\/g, "/")}`); return; }
      // The system "save as": octet-stream, so that it keeps .gcp rather than adding .zip.
      const name = await saveStagedFileToDevice(path, fileName, "application/octet-stream");
      if (name !== null) showDialog(`工程已保存为 ${name}`);
    } else {
      const bytes = await exportProjectArchive(manager, project);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const link = document.createElement("a"); link.href = url;
      link.download = fileName;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  });
  const cancel = () => {
    const notify = afterCancel.current;
    afterOpen.current = undefined; afterCancel.current = undefined;
    notify?.();
  };
  useEffect(() => {
    const element = input.current;
    element?.addEventListener("cancel", cancel);
    return () => element?.removeEventListener("cancel", cancel);
  }, []);
  const open = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
    if (!file) { cancel(); return; }
    const onLoaded = afterOpen.current;
    afterOpen.current = undefined; afterCancel.current = undefined;
    const before = latest.current;
    void run("open", async () => {
      if (!/\.gcp$/i.test(file.name)) throw new UserFacingError("请选择 .gcp 格式的工程文件。");
      const { importProjectArchive } = await import("../../project/projectArchive");
      const project = await importProjectArchive(manager, new Uint8Array(await file.arrayBuffer()));
      if (latest.current !== before) throw new UserFacingError("读取期间当前谱面已改动，为避免覆盖已取消打开，请重试。");
      restore(project); onLoaded?.();
    });
  };
  return { input, busy, save, open, cancel, choose: (onLoaded?: () => void, onCancelled?: () => void) => {
    if (!busyRef.current) { afterOpen.current = onLoaded; afterCancel.current = onCancelled; input.current?.click(); }
  } };
}
