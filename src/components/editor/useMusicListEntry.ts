import { useLayoutEffect, useRef, useState } from "react";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { ensureOfficialMusicLibrary, type OfficialLibrary } from "../../services/officialMusicLibrary";
import { originalLoading } from "../originalLoadingState";
import type { MusicSource } from "../MusicSourceChoiceDialog";

type EntryStep = "loading" | "partial" | "unavailable" | "ask" | "choose";

/** Runs before the page switch so neither the list nor its sample starts behind an error dialog. */
export function useMusicListEntry(showList: (source: MusicSource) => void) {
  const manager = useApplicationResourceManager();
  const entered = useRef(false);
  const failures = useRef(0);
  const waiting = useRef<Promise<OfficialLibrary> | null>(null);
  const [step, setStep] = useState<EntryStep | null>(null);

  useLayoutEffect(() => () => { waiting.current = null; }, []);
  useLayoutEffect(() => {
    if (!step) return;
    // The indicator stays behind the choices. Only a running request takes input away from them.
    return originalLoading.hold("network", {}, { blockInput: step === "loading" }).release;
  }, [step]);

  const show = (source: MusicSource) => {
    setStep(null);
    showList(source);
  };
  const open = async (source: MusicSource) => {
    if (waiting.current) return;
    if (source !== "official") return show(source);
    const round = ensureOfficialMusicLibrary(manager);
    if (entered.current) return show(source);

    waiting.current = round;
    setStep("loading");
    const result = await round;
    if (waiting.current !== round) return;
    waiting.current = null;
    // A valid filter can hide every song. Only the unfiltered catalog decides availability.
    if (result.songs.length && !result.error) return show(source);
    failures.current++;
    setStep(result.songs.length ? "partial" : "unavailable");
  };
  // Only show() commits navigation, so closing keeps the original page, source and selection.
  const close = () => setStep(null);
  return {
    open, step,
    shown() { entered.current = true; },
    retry() { void open("official"); },
    ignore() { show("official"); },
    cancelFailure() { if (failures.current >= 2) setStep("ask"); else close(); },
    choose() { setStep("choose"); },
    close,
  };
}
