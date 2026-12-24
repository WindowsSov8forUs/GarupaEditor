import { isNetworkUnreachable } from "../services/downloadError";
import { userFacingReason } from "../services/userFacingError";
import { appLog } from "../logging/applicationLogger";
import { resourceFailureAsError } from "../resources/contracts";
import { originalSkinResourceRef } from "../resources/originalSkinResourceRef";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";
import { type ResourceConsumerLease } from "../resources/contracts";
import { CURRENT_NORMAL_SOUND_SKINS } from "../simulator/public/settings";

type Sounds = { resource: string; tap: string; flick: string };
export function useOriginalSkinSound(setting: number, gain: number, onError?: (message: string, unreachable?: boolean) => void,
  mode: "preview" | "one-shot" = "preview", selectedResource?: string) {
  const manager = useApplicationResourceManager(), report = useRef(onError); report.current = onError;
  const gainRef = useRef(gain); gainRef.current = gain;
  const resource = selectedResource ?? `sound/tapseskin/${CURRENT_NORMAL_SOUND_SKINS.find(row => row.setting === setting)?.bundleName}`;
  const [sounds, setSounds] = useState<Sounds | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const oneShots = useRef(new Set<HTMLAudioElement>());
  const stop = useCallback(() => {
    player.current?.pause(); player.current = null;
    for (const audio of oneShots.current) audio.pause();
    oneShots.current.clear();
  }, []);
  useEffect(() => {
    let active = true, finished = false, lease: ResourceConsumerLease | null = null;
    const release = () => {
      const owner = lease; lease = null;
      if (owner) void owner.release().catch(error => console.error("Skin sound cleanup failed", error));
    };
    setSounds(null);
    void (async () => {
      const ref = originalSkinResourceRef(resource);
      if (ref.status === "rejected") throw resourceFailureAsError(ref.failure);
      const catalog = await manager.prepareCatalogForRefs("bestdori", [ref.value]);
      if (catalog.status === "rejected") throw resourceFailureAsError(catalog.failure);
      if (!active) return;
      const snapshot = await manager.createSnapshotFromRefs({ "preview.sound": ref.value });
      if (snapshot.status === "rejected") throw resourceFailureAsError(snapshot.failure);
      if (!active) return;
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") throw resourceFailureAsError(acquired.failure);
      lease = acquired.value;
      if (!active) return;
      const owner = lease;
      const resolve = async (stem: string) => {
        const files = owner.listFiles("preview.sound").filter(file =>
          new RegExp(`^${stem}\\.(mp3|wav|ogg)$`, "i").test(file.logicalPath.split("/").pop()!));
        if (files.length !== 1) throw new Error(`Original sound requires one ${stem} payload.`);
        return owner.openObjectUrl("preview.sound", files[0]!.logicalPath);
      };
      const tap = await resolve("perfect"), flick = await resolve("flick");
      if (active) setSounds({ resource, tap, flick });
    })().catch(error => {
      release();
      const reason = userFacingReason(error);
      if (reason === null) appLog("error", "skin-preview.sound-failed", { error });
      if (active) report.current?.(reason ?? "皮肤音效读取失败。", isNetworkUnreachable(error));
    }).finally(() => { finished = true; if (!active) release(); });
    return () => {
      active = false;
      stop();
      if (finished) release();
    };
  }, [manager, resource, stop]);
  const play = useCallback((type: "tap" | "flick") => {
    if (!sounds || sounds.resource !== resource) return;
    const currentGain = gainRef.current;
    if (!Number.isFinite(currentGain) || currentGain < 0 || currentGain > 1) {
      appLog("error", "skin-preview.sound-volume-invalid", { gain: currentGain }); report.current?.("音效无法播放。"); return;
    }
    if (mode === "preview") player.current?.pause();
    const audio = new Audio(sounds[type]);
    if (mode === "preview") player.current = audio;
    else {
      oneShots.current.add(audio);
      audio.addEventListener("ended", () => oneShots.current.delete(audio), { once: true });
    }
    audio.volume = currentGain;
    void audio.play().catch(error => {
      oneShots.current.delete(audio);
      appLog("error", "skin-preview.sound-play-failed", { error });
      report.current?.("音效无法播放。");
    });
  }, [sounds, resource, mode]);
  const ready = sounds?.resource === resource;
  return useMemo(() => ({ ready, play, stop }), [ready, play, stop]);
}
