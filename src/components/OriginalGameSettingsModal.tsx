import { originalLoading } from "./originalLoadingState";
import { appLog, startOperation } from "../logging/applicationLogger";
import { isNetworkUnreachable } from "../services/downloadError";
import { userFacingReason } from "../services/userFacingError";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useOriginalUiSound } from "./OriginalUiSound";
import type { EditorOptionSettings } from "../chartCore";
import { OriginalAuthoredDialog } from "./OriginalAuthoredDialog";
import { OriginalPageViewport } from "./OriginalPageViewport";
import { OriginalSkinSettingsPage } from "./OriginalSkinSettingsPage";
import { useOriginalSkinPreviewResources } from "./useOriginalSkinPreviewResources";
import { useOriginalAnimatedSkinResources } from "./useOriginalAnimatedSkinResources";
import { useOriginalPreviewParticleResources } from "./useOriginalPreviewParticleResources";
import { useOriginalSkinSound } from "./useOriginalSkinSound";
import { OriginalSettingsGuide, type OriginalSettingsGuideKey } from "./OriginalSettingsGuide";
import { OriginalRhythmAdjustDialog } from "./OriginalRhythmAdjustDialog";
import { OriginalPrefabModel, ORIGINAL_PREFABS, originalRef, type OriginalData } from "./originalPrefabModel";
import { buildOriginalSettingsPage, type OriginalSettingsDraft } from "./originalSettingsPage";
import { OriginalPageVisible, type OriginalButtonBinding } from "./OriginalPrefabView";
import { resolveOriginalPreviewSkin } from "../simulator/public/settings";
import { OriginalSpecialSkinRow } from "./OriginalSpecialSkinRow";
import { OriginalSpecialSkinSelectDialog, OriginalSpecialSkinDetailDialog } from "./OriginalSpecialSkinDialogs";
import { useOriginalSpecialSkinPreparation } from "./useOriginalSpecialSkinPreparation";
import { hasAppliedSpecialComponent, selectSpecialSkin, selectableSpecialSkins, specialSkinMaster, type SelectedSpecialSkin } from "./originalSpecialSkinSelection";

/** `onSettingsError`'s message is the reason, written for users; empty when there is none to show. */
type Props = {
  open: boolean;
  onClose: () => void;
  playbackFps: number;
  playbackMvAlphaPercent: number;
  playbackAllPerfectStatusDisplayMode: boolean;
  onPlaybackFpsChange: (value: number) => void;
  onPlaybackMvAlphaPercentChange: (value: number) => void;
  onPlaybackAllPerfectStatusDisplayModeChange: (value: boolean) => void;
  optionSettings: EditorOptionSettings;
  onApplyOptionSettings: (value: EditorOptionSettings) => boolean | void | Promise<boolean | void>;
  onSettingsError?: (message: string, unreachable?: boolean) => void;
};
const shell = new OriginalPrefabModel(ORIGINAL_PREFABS.rhythmgamesettingdialog!);
const tabComponents = [...shell.components.values()].filter(item => item.kind === "LockableTabButton")
  .sort((a, b) => a.data.tabIndex - b.data.tabIndex);
const fromProps = (props: Props): OriginalSettingsDraft => ({ options: props.optionSettings, fps: props.playbackFps,
  alpha: props.playbackMvAlphaPercent, combo: props.playbackAllPerfectStatusDisplayMode });

export function OriginalGameSettingsModal(props: Props) {
  const [draft, setDraft] = useState(() => fromProps(props));
  const [saving, setSaving] = useState(false);
  const [guide, setGuide] = useState<OriginalSettingsGuideKey | null>(null);
  const [rhythmAdjust, setRhythmAdjust] = useState(false);
  const [specialDialog, setSpecialDialog] = useState<"limited" | "collabo" | "detail" | null>(null);
  const [specialDetail, setSpecialDetail] = useState<SelectedSpecialSkin | null>(null);
  const [specialDialogClosing, setSpecialDialogClosing] = useState(false);
  const [preparingSkin, setPreparingSkin] = useState(false);
  const prepareSkin = useOriginalSpecialSkinPreparation();
  const skinRequest = useRef(0), preparingRef = useRef(false);
  useEffect(() => () => { skinRequest.current++; }, []);
  // OptionTabPageController hides its pages; LiveSkinSettings retains the preview.
  const scrollStates = useRef(Array.from({ length: 4 }, () => ({ value: 0 })));
  const visitedPages = useRef(new Set<number>());
  const sound = useOriginalUiSound();
  useLayoutEffect(() => {
    sound?.previewVolume(props.open ? draft.options.simulatorSettings.systemSeVolumePercent : null);
    return () => sound?.previewVolume(null);
  }, [sound, props.open, draft.options.simulatorSettings.systemSeVolumePercent]);
  const savingRef = useRef(false), current = useRef(props); current.current = props;
  const [ready, setReady] = useState(false);
  // Prepare the selected resources during editor startup and retain their leases
  // across dialog lifetimes. Only the visible page owns a renderer and playback.
  const previewOptions = props.open && ready ? draft.options : props.optionSettings;
  const skin = previewOptions.simulatorSettings.skin;
  const recipe = useMemo(() => resolveOriginalPreviewSkin(skin), [skin]);
  const [resourceError, setResourceError] = useState("");
  // The last skin whose preview resources all loaded. A choice whose resources cannot be prepared (not downloaded
  // while offline) returns to it, so the dialog never saves a skin the live could not load.
  const lastPreparedSkin = useRef(skin), enteredRef = useRef(false), revertingSkin = useRef(false);
  const resourceErrorUnreachable = useRef(false);
  const reportResourceError = useCallback((message: string, unreachable = false) => {
    appLog("warn", "settings.skin-preview-failed", { message });
    if (enteredRef.current) {
      if (revertingSkin.current) return;
      revertingSkin.current = true;
      const restored = lastPreparedSkin.current;
      setDraft(old => ({ ...old, options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings, skin: restored } } }));
      current.current.onSettingsError?.(unreachable
        ? "无法连接 Bestdori，该皮肤尚未下载，已恢复原设置。"
        : `该皮肤加载失败，已恢复原设置。\n${message}`);
      return;
    }
    resourceErrorUnreachable.current = unreachable;
    setResourceError(message); current.current.onSettingsError?.(message, unreachable);
  }, []);
  const previewResources = useOriginalSkinPreviewResources(recipe, reportResourceError);
  const previewAnimated = useOriginalAnimatedSkinResources(recipe, reportResourceError);
  const previewEffects = useOriginalPreviewParticleResources(skin, reportResourceError);
  const previewSound = useOriginalSkinSound(skin.judgeSE,
    previewOptions.noteSeVolumePercent * previewOptions.simulatorSettings.masterVolumePercent / 10000, reportResourceError, "preview", recipe.tapSE.logicalResource!);
  useEffect(() => {
    if (props.open) {
      scrollStates.current.forEach(state => { state.value = 0; });
      setDraft(fromProps(current.current)); setReady(true);
    }
    else { skinRequest.current++; preparingRef.current = false; setPreparingSkin(false); setSpecialDialog(null); setSpecialDialogClosing(false);
      setReady(false); setGuide(null); setRhythmAdjust(false); visitedPages.current.clear(); }
  }, [props.open]);
  const previewReady = !!previewResources.lane && !!previewResources.judge && Object.keys(previewResources.note).length > 0
    && Object.keys(previewResources.directional).length > 0 && !!previewAnimated && !!previewEffects && previewSound.ready;
  const [entered, setEntered] = useState(false);
  enteredRef.current = entered;
  useEffect(() => {
    if (!previewReady) return;
    lastPreparedSkin.current = skin; revertingSkin.current = false;
  }, [previewReady, skin]);
  useEffect(() => {
    if (!props.open) { setEntered(false); return; }
    if (previewReady) setEntered(true);
    else if (resourceError && !entered) { current.current.onSettingsError?.(resourceError, resourceErrorUnreachable.current); current.current.onClose(); }
  }, [props.open, previewReady, resourceError, entered]);
  useEffect(() => {
    if (props.open && !entered && !resourceError) return originalLoading.hold("network", {}).release;
  }, [props.open, entered, resourceError]);
  const tab = draft.options.simulatorSettings.lastTab;
  // Prepare all retained settings pages before presenting the dialog so a first
  // tab visit does not start image decoding or create its preview renderer.
  if (props.open && ready) for (let index = 0; index < 4; index++) visitedPages.current.add(index);
  // Each page only rebuilds when its own fields change; add any new draft field read by a page here.
  const openRhythmAdjust = useCallback(() => setRhythmAdjust(true), []);
  const { options, fps, alpha, combo } = draft;
  const sim = options.simulatorSettings;
  const page0 = useMemo(() => buildOriginalSettingsPage(0, draft, setDraft, setGuide, openRhythmAdjust), [
    options.rhythmNoteSpeed,
    options.rhythmNoteSizePercent,
    sim.judgementAdjustValue,
    sim.judgementAdjustValueB,
    sim.suddenRate,
    sim.suddenLane,
    sim.hideCombo,
    sim.displayComboPosition,
    options.simultaneousLineEnabled,
    options.colorAssistEnabled,
    options.mirrorEnabled,
    options.clickEffectEnabled,
    options.longLineBrightnessPercent,
    openRhythmAdjust,
  ]);
  const page1 = useMemo(() => buildOriginalSettingsPage(1, draft, setDraft, setGuide, openRhythmAdjust), [
    sim.lightGraphicsMode,
    fps,
    sim.hideFastSlow,
    combo,
    alpha,
    sim.lightModeBrightness,
    sim.musicVolumePercent,
    options.noteSeVolumePercent,
    openRhythmAdjust,
  ]);
  const page2 = useMemo(() => buildOriginalSettingsPage(2, draft, setDraft, setGuide, openRhythmAdjust), [
    sim.skin,
    openRhythmAdjust,
  ]);
  const page3 = useMemo(() => buildOriginalSettingsPage(3, draft, setDraft, setGuide, openRhythmAdjust), [
    sim.systemBgmVolumePercent,
    sim.systemSeVolumePercent,
    openRhythmAdjust,
  ]);
  const pages = [page0, page1, page2, page3];
  const commitSpecial = (special: SelectedSpecialSkin) => {
    setDraft(old => ({ ...old, options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings,
      skin: { ...old.options.simulatorSettings.skin, special: hasAppliedSpecialComponent(special) ? special : { kind: "none" } },
      ...(special.kind === "collabo" ? { rememberedCollaboSkin: special } : { rememberedLimitedSkin: special }) } } }));
  };
  const applySpecial = async (special: SelectedSpecialSkin) => {
    appLog("info", "settings.special-skin.select", { kind: special.kind, id: special.kind === "limited" ? special.limitedSkinId : special.seasonSpecialId });
    if (preparingRef.current) return;
    // Original radio/detail changes notify the preview immediately. Only the
    // past Limited selection dialog waits for its asset download before closing.
    if (specialDialog !== "limited") {
      commitSpecial(special); setSpecialDialogClosing(true); return;
    }
    const request = ++skinRequest.current;
    preparingRef.current = true; setPreparingSkin(true);
    // The original loading screen shows the single-transfer download progress while the packages are fetched.
    const loading = originalLoading.hold("network", {}, { downloadProgress: true, blockInput: true });
    let lease: Awaited<ReturnType<typeof prepareSkin>> | undefined;
    try {
      lease = await prepareSkin({ ...draft.options.simulatorSettings.skin, special });
      if (skinRequest.current !== request) return;
      commitSpecial(special); setSpecialDialogClosing(true);
    } catch (cause) {
      const reason = userFacingReason(cause);
      if (reason === null) appLog("error", "settings.special-skin-prepare-failed", { cause });
      if (skinRequest.current === request) props.onSettingsError?.(reason ?? "限定皮肤资源读取失败。", isNetworkUnreachable(cause));
    } finally {
      loading.release();
      if (lease) void lease.release().catch(console.error);
      if (skinRequest.current === request) { preparingRef.current = false; setPreparingSkin(false); }
    }
  };
  const enabledSpecial = draft.options.simulatorSettings.skin.special;
  const closeSpecial = () => { if (!preparingRef.current) setSpecialDialogClosing(true); };
  const specialClosed = () => { setSpecialDetail(null); setSpecialDialog(null); setSpecialDialogClosing(false); };
  const selectable = selectableSpecialSkins();
  const firstCollabo = selectable.find(row => row.kind === "collabo");
  const firstLimited = selectable.find(row => row.kind === "limited");
  // The limited list comes from the official masters; with none loaded there is nothing to remember.
  const rememberedCollabo = enabledSpecial.kind === "collabo" ? enabledSpecial : draft.options.simulatorSettings.rememberedCollaboSkin
    ?? (firstCollabo ? selectSpecialSkin(firstCollabo) : undefined);
  const rememberedLimited = enabledSpecial.kind === "limited" ? enabledSpecial : draft.options.simulatorSettings.rememberedLimitedSkin
    ?? (firstLimited ? selectSpecialSkin(firstLimited) : undefined);
  const setSpecialKind = (kind: "collabo" | "limited" | "none") => {
    if (kind === enabledSpecial.kind || preparingRef.current) return;
    if (kind === "none") setDraft(old => ({ ...old, options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings,
      skin: { ...old.options.simulatorSettings.skin, special: { kind: "none" } } } } }));
    else {
      const remembered = kind === "collabo" ? rememberedCollabo : rememberedLimited;
      if (remembered) commitSpecial(selectSpecialSkin(specialSkinMaster(remembered)));
    }
  };
  const save = async () => {
    if (savingRef.current || preparingRef.current) return;
    savingRef.current = true; setSaving(true);
    const finish = startOperation("settings.apply", { tab });
    try {
      const accepted = await props.onApplyOptionSettings(draft.options);
      if (accepted === false) { finish("Settings application rejected"); return; }
      props.onPlaybackFpsChange(draft.fps);
      props.onPlaybackMvAlphaPercentChange(draft.alpha); props.onPlaybackAllPerfectStatusDisplayModeChange(draft.combo);
      finish(); setReady(false); props.onClose();
    } catch (error) {
      finish(error);
      props.onSettingsError?.(userFacingReason(error) ?? "", isNetworkUnreachable(error));
    } finally { savingRef.current = false; setSaving(false); }
  };
  const components: Record<number, OriginalData> = {};
  const unlockedNodes: Record<number, { active: boolean }> = {};
  const buttons: Record<number, OriginalButtonBinding | undefined> = {};
  for (const item of tabComponents) {
    const active = item.data.tabIndex === tab;
    for (const ref of [item.data.lockSprite, item.data.lockCoverSprite]) {
      const component = shell.components.get(originalRef(ref));
      if (component) unlockedNodes[component.node] = { active: false };
    }
    components[originalRef(item.data.tabSprite)] = {
      mSpriteName: active ? item.data.tabActiveSpriteName : item.data.tabDeactiveSpriteName,
    };
    components[originalRef(item.data.captionLabel)] = { mColor: active
      ? { r: 1, g: 59 / 255, b: 114 / 255, a: 1 } : { r: 1, g: 1, b: 1, a: 1 } };
    const button = shell.componentAt(item.node, "StarUIButton")!;
    buttons[button.id] = { role: "tab", selected: active, navigationIndex: item.data.tabIndex,
      label: shell.text(shell.components.get(originalRef(item.data.captionLabel))!),
      action: () => setDraft(old => ({ ...old, options: { ...old.options,
        simulatorSettings: { ...old.options.simulatorSettings, lastTab: item.data.tabIndex } } })),
    };
  }
  buttons[127] = { action: () => void save(), label: shell.text(shell.components.get(124)!) };
  const model = new OriginalPrefabModel(shell.prefab, { components, nodes: {
    ...unlockedNodes,
    [shell.nodeAt("etc/specialSkinBalloon").id]: { active: false },
  } });
  const pageOrigin = shell.transform(shell.nodeAt("Pages/PageRoot").id);
  return <><OriginalAuthoredDialog open={props.open && ready && entered} model={model} bindings={{ buttons }}
    motion="slide-left" busy={saving || preparingSkin} onClose={() => void save()}>
    {props.open && ready && <div className="original-prefab-origin" style={{ left: pageOrigin.x, top: -pageOrigin.y }}>
      {[...visitedPages.current].map(index => <OriginalPageVisible.Provider key={index} value={index === tab}>
        <div style={{ display: index === tab ? "contents" : "none" }}>
        {index === 2 ? <OriginalSkinSettingsPage model={pages[index]!.model} bindings={pages[index]!.bindings}
          resources={previewResources} animated={previewAnimated} effects={previewEffects} sound={previewSound}
          specialRow={<OriginalSpecialSkinRow selected={enabledSpecial} busy={preparingSkin}
            onKind={setSpecialKind} onSelect={() => { if (enabledSpecial.kind !== "none") setSpecialDialog(enabledSpecial.kind); }}
            onDetail={() => { if (enabledSpecial.kind !== "none") { setSpecialDetail(enabledSpecial); setSpecialDialog("detail"); } }} />}
          draft={draft} visible={index === tab} onError={props.onSettingsError} scrollState={scrollStates.current[index]} />
          : <OriginalPageViewport model={pages[index]!.model} bindings={pages[index]!.bindings} scrollState={scrollStates.current[index]} />}
      </div></OriginalPageVisible.Provider>)}
    </div>}
  </OriginalAuthoredDialog>
    {props.open && (specialDialog === "limited" || specialDialog === "collabo") && <OriginalSpecialSkinSelectDialog kind={specialDialog}
      initial={specialDialog === "limited" ? rememberedLimited ?? { kind: "none" } : rememberedCollabo ?? { kind: "none" }}
      open={!specialDialogClosing} onClosed={specialClosed}
      equipped={enabledSpecial} busy={preparingSkin} onApply={value => void applySpecial(value)}
      onClose={closeSpecial} onError={props.onSettingsError} />}
    {props.open && specialDialog === "detail" && specialDetail &&
      <OriginalSpecialSkinDetailDialog initial={specialDetail} open={!specialDialogClosing} onClosed={specialClosed}
        busy={preparingSkin} onApply={value => void applySpecial(value)} onClose={closeSpecial} />}
    <OriginalSettingsGuide route={props.open ? guide : null} onClose={() => setGuide(null)}
      onError={message => props.onSettingsError?.(message)} />
    {props.open && rhythmAdjust && <OriginalRhythmAdjustDialog draft={draft} onClose={() => setRhythmAdjust(false)}
      onError={message => props.onSettingsError?.(message)} onDecide={value => setDraft(old => ({ ...old,
        options: { ...old.options, simulatorSettings: { ...old.options.simulatorSettings, judgementAdjustValue: value } } }))} />}
  </>;
}
