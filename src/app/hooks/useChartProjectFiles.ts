import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntimeEnvironment } from "../../services/bestdori/transport";
import { isMobileRuntime, saveStagedFileToDevice } from "../mobileRuntime";
import { startOperation } from "../../logging/applicationLogger";
import { userFacingErrorMessage } from "../../services/downloadError";
import type { ApplicationResourceManager } from "../../resources/applicationResourceManager";
import { captureChartProject } from "../../project/projectResources";
import type { ChartProject, ChartProjectDraft } from "../../project/chartProject";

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
    catch (error) { finish(error); showDialog(`项目${kind === "open" ? "打开" : "保存"}失败：\n${userFacingErrorMessage(error)}`, "error"); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const save = () => run("save", async () => {
    const project = await captureChartProject(manager, draft);
    const { exportProjectArchive, exportProjectArchiveNatively } = await import("../../project/projectArchive");
    // A title's trailing dots and spaces are dropped: "A." would otherwise be saved as "A..gcp".
    const fileName = `${project.metadata.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "chart"}.gcp`;
    if (isTauriRuntimeEnvironment()) {
      // The application writes the archive from its resource store; media bytes never enter the page.
      const path = await exportProjectArchiveNatively(manager, project, fileName, (command, args) => invoke<string | null>(command, args));
      if (path === null) return;
      if (!isMobileRuntime()) { showDialog(`项目已保存到 ${path.replace(/\\/g, "/")}`); return; }
      // The system "save as": octet-stream, so that it keeps .gcp rather than adding .zip.
      const name = await saveStagedFileToDevice(path, fileName, "application/octet-stream");
      if (name !== null) showDialog(`项目已保存为 ${name}`);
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
      if (!/\.gcp$/i.test(file.name)) throw new Error("请选择 .gcp 项目文件。");
      const { importProjectArchive } = await import("../../project/projectArchive");
      const project = await importProjectArchive(manager, new Uint8Array(await file.arrayBuffer()));
      if (latest.current !== before) throw new Error("读取期间当前谱面发生了修改，已保留当前内容，请重新打开项目。");
      restore(project); onLoaded?.();
    });
  };
  return { input, busy, save, open, cancel, choose: (onLoaded?: () => void, onCancelled?: () => void) => {
    if (!busyRef.current) { afterOpen.current = onLoaded; afterCancel.current = onCancelled; input.current?.click(); }
  } };
}
