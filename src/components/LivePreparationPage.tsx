import { createPortal } from "react-dom";
import { usePreparationPending } from "./PagePreparation";
import { useEffect, useRef, useState } from "react";
import source from "../data/originalSongDetailProfile.json";
import type { ChartMetadata } from "../chartCore";
import type { SimulatorModeSelection } from "../app/simulator/preAdaptationContract";
import { OriginalPrefabModel, type OriginalComponent, type OriginalNode, type OriginalPrefab } from "./originalPrefabModel";
import { OriginalPrefabView } from "./OriginalPrefabView";
import { OriginalAuthoredDialog } from "./OriginalAuthoredDialog";
import { UiPageViewport } from "./UiViewport";
import { DIFFICULTY_LABEL_STYLE } from "./text/difficultyLabelStyle";
import recordModeIcon from "../assets/icons/record-mode-switch.svg";

const prefabs = source.prefabs as unknown as Record<keyof typeof source.prefabs, OriginalPrefab>;
/**
 * SwitchPracticeButton (the round 排练模式 / 演出 switch): its root, button, icon sprite and caption label; the
 * button's circle sprite and collider; the icon's and caption's nodes.
 */
const PRACTICE_SWITCH = { root: 86, button: 334, icon: 282, label: 272, circle: 235, collider: 214, iconNode: 46,
  labelNode: 56, cover: 57 } as const;
/**
 * The 录制 switch: SwitchPracticeButton's white circle closed in around the icon alone (0.7 of its 88×92, no caption),
 * under the switch with 12 between the circles. The icon (0.88 of its 48×43, for room inside the circle) centres in
 * it, 2 above its middle for the circle's shadow.
 */
const RECORD_SWITCH_SCALE = 0.7;
const RECORD_SWITCH_Y = -177 + 1 - 92 / 2 - 12 - 92 * RECORD_SWITCH_SCALE / 2;
const RECORD_ICON = { width: 42, height: 38, y: 1 + 2 };
/**
 * The 录制 switch: a copy of SwitchPracticeButton with the 录制 mode's icon. It turns the 录制 mode on over 演出 or
 * 排练 and off back to it; while it is on, the 排练模式 switch is covered and takes no taps.
 */
const { prefab: PREPARATION, recordSwitch: RECORD_SWITCH } = (() => {
  const base = prefabs.livePreparation;
  const root = base.nodes.find(node => node.id === PRACTICE_SWITCH.root)!;
  const subtree = base.nodes.filter(node => node.path === root.path || node.path.startsWith(`${root.path}/`));
  const nodeIds = new Map<number, number>(), componentIds = new Map<number, number>();
  let nodeId = Math.max(...base.nodes.map(node => node.id));
  let transformId = Math.max(...base.nodes.map(node => node.transformId));
  let componentId = Math.max(...base.components.map(component => component.id));
  for (const node of subtree) nodeIds.set(node.id, ++nodeId);
  const path = (old: string) => `${root.path.replace(/[^/]+$/, "RecordSwitchButton")}${old.slice(root.path.length)}`;
  const nodes: OriginalNode[] = subtree.map(node => ({ ...node, id: nodeIds.get(node.id)!, transformId: ++transformId,
    parent: node.id === root.id ? node.parent : nodeIds.get(node.parent!)!, path: path(node.path),
    active: node.id === PRACTICE_SWITCH.labelNode ? false : node.active,
    position: node.id === root.id ? { ...node.position, y: RECORD_SWITCH_Y }
      : node.id === PRACTICE_SWITCH.iconNode ? { ...node.position, x: 0, y: RECORD_ICON.y } : node.position }));
  const smaller = (value: unknown) => Math.round(Number(value) * RECORD_SWITCH_SCALE);
  const copied = base.components.filter(component => nodeIds.has(component.node));
  for (const component of copied) componentIds.set(component.id, ++componentId);
  const transformIds = new Map(subtree.map((node, index) => [node.transformId, nodes[index]!.transformId]));
  // References inside the switch (its button's pressed cover and tween target, the label it sets) go to the copy's
  // own parts, or pressing the 录制 switch would show the press on the 排练模式 one. (Node, transform and component ids
  // do not overlap in the original's data.)
  const local = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(local);
    if (!value || typeof value !== "object") return value;
    if ("m_PathID" in value) {
      const id = (value as { m_PathID: number }).m_PathID;
      return { ...value, m_PathID: componentIds.get(id) ?? nodeIds.get(id) ?? transformIds.get(id) ?? id };
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, local(item)]));
  };
  const components: OriginalComponent[] = copied.map(component => {
    const own = local(component.data) as OriginalComponent["data"];
    const data = component.id === PRACTICE_SWITCH.circle
      ? { ...own, mWidth: smaller(own.mWidth), mHeight: smaller(own.mHeight) }
      : component.id === PRACTICE_SWITCH.icon ? { ...own, mWidth: RECORD_ICON.width, mHeight: RECORD_ICON.height }
      : component.id === PRACTICE_SWITCH.collider ? { ...own, m_Size: {
        x: smaller((own.m_Size as { x: number }).x), y: smaller((own.m_Size as { y: number }).y) } }
      : own;
    return { ...component, id: componentIds.get(component.id)!, node: nodeIds.get(component.node)!, data };
  });
  return {
    prefab: { ...base, nodes: [...base.nodes, ...nodes], components: [...base.components, ...components] } as OriginalPrefab,
    recordSwitch: { root: nodeIds.get(root.id)!, button: componentIds.get(PRACTICE_SWITCH.button)!,
      icon: componentIds.get(PRACTICE_SWITCH.icon)!, label: componentIds.get(PRACTICE_SWITCH.label)! },
  };
})();
const word = (key: keyof typeof source.wording) => source.wording[key].replace(/\\n/g, "\n");
const rgba = (value: number) => ({ r: (value >> 16 & 255) / 255, g: (value >> 8 & 255) / 255, b: (value & 255) / 255, a: 1 });

function DemoPlayDialog({ open, auto, onClose, onConfirm }: {
  open: boolean; auto: boolean; onClose(): void; onConfirm(auto: boolean): void;
}) {
  const [draft, setDraft] = useState(auto);
  useEffect(() => { if (open) setDraft(auto); }, [open, auto]);
  const model = new OriginalPrefabModel(prefabs.demoPlayDialog, { nodes: { 17: { active: false } }, components: {
    52: { mText: word("dialog_demoPlaySelect_title") },
    40: { mText: word("dialog_demoPlaySelect_message") },
    45: { mText: word("dialog_demoPlaySelect_caution") },
    54: { mText: word("word_demoPlay") },
  } });
  return <OriginalAuthoredDialog open={open} model={model} onClose={onClose} bindings={{
    radios: { 46: { index: draft ? 0 : 1, onChange: index => setDraft(index === 0),
      labelWidth: source.livePreparation.demo.labelWidth, labelHeight: source.livePreparation.demo.labelHeight } },
    buttons: { 47: { action: () => { onConfirm(draft); onClose(); } } },
  }} />;
}

/** MusicVideoDownloadDialog for MV Live. The saved quality and catalog download size are
 * not available to the editor before downloading, so those two rows stay hidden, and the window closes up over the
 * space they took: the header and message move down, the caption and buttons up, every margin kept. */
const MV_DOWNLOAD_HIDDEN_ROWS = 200;
const mvDownloadNodeY = (id: number) => prefabs.mvDownloadDialog.nodes.find(node => node.id === id)!.position.y;
const mvDownloadWindowHeight = prefabs.mvDownloadDialog.components.find(component => component.id === 46)!.data.mHeight as number;
export function MvDownloadDialog({ open, onCancel, onConfirm }: { open: boolean; onCancel(): void; onConfirm(): void }) {
  const shift = MV_DOWNLOAD_HIDDEN_ROWS / 2;
  const model = new OriginalPrefabModel(prefabs.mvDownloadDialog, { nodes: {
    5: { active: false }, 21: { active: false },
    1: { y: mvDownloadNodeY(1) - shift }, 3: { y: mvDownloadNodeY(3) - shift },
    7: { y: mvDownloadNodeY(7) + shift }, 4: { y: mvDownloadNodeY(4) + shift },
  }, components: {
    46: { mHeight: mvDownloadWindowHeight - MV_DOWNLOAD_HIDDEN_ROWS },
    48: { mText: word("dialog_downloadForMVLive_title") },
    52: { mText: word("dialog_downloadForMVLive_message") },
    47: { mText: word("dialog_downloadMV_settingCaption") },
  } });
  return <OriginalAuthoredDialog open={open} model={model} onClose={onCancel}
    bindings={{ buttons: { 55: { action: onCancel }, 63: { action: onConfirm } } }} />;
}

/** SoloLiveDeckSelect's lower components; team/deck and account rewards are omitted. */
export function LivePreparationPage({ metadata, mode, onModeChange, mvEnabled, hasMv, hasSpecialNotes,
  onMvChange, onSettings, onStart, resourcesReady, recordMode, onRecordModeChange, recordingQuality, onRecordingSettings }: {
  metadata: ChartMetadata; mode: SimulatorModeSelection; onModeChange(mode: SimulatorModeSelection): void;
  mvEnabled: boolean; hasMv: boolean; hasSpecialNotes: boolean; onMvChange(enabled: boolean): void;
  onSettings(): void; onStart(mode: SimulatorModeSelection): Promise<void>; resourcesReady: boolean;
  /** The 录制 mode: 录制开始 records the auto play of the whole chart as a video (the session is a live's). */
  recordMode: boolean;
  onRecordModeChange(on: boolean): void;
  /** 录制设定: the video's size. */
  /** The quality 录制设定 has chosen (极高, 高, 中, 低), in its button's balloon. */
  recordingQuality: string;
  onRecordingSettings(): void;
}) {
  usePreparationPending(!resourcesReady);
  const [demoOpen, setDemoOpen] = useState(false), [switching, setSwitching] = useState(false);
  const [launching, setLaunching] = useState(false);
  const animationRoot = useRef<HTMLDivElement>(null), animation = useRef(0), locked = useRef(false);
  useEffect(() => () => cancelAnimationFrame(animation.current), []);
  const practice = mode.sessionMode === "rehearsal" && !recordMode, auto = mode.inputMode === "auto";
  const live = !practice && !recordMode;
  // The round switches: 排练模式 ⇄ 演出 (covered in 录制), and 录制 on over either and off back to it.
  const rehearsal = mode.sessionMode === "rehearsal";
  const togglePractice = () => switchMode(() => onModeChange({ ...mode, sessionMode: rehearsal ? "live" : "rehearsal" }));
  const toggleRecord = () => switchMode(() => onRecordModeChange(!recordMode));
  const switchMode = (change: () => void) => {
    if (locked.current) return;
    locked.current = true; setSwitching(true);
    const duration = source.livePreparation.switchAnimation.durationSeconds * 1000;
    const distance = -source.livePreparation.switchAnimation.hiddenY;
    let start: number | undefined, changed = false;
    const update = (now: number) => {
      start ??= now;
      const elapsed = now - start;
      if (elapsed >= duration && !changed) {
        changed = true;
        change();
      }
      const progress = Math.min(1, (changed ? elapsed - duration : elapsed) / duration);
      const eased = 1 - (1 - progress) ** 2;
      if (animationRoot.current) animationRoot.current.style.transform = `translateY(${distance * (changed ? 1 - eased : eased)}px)`;
      if (elapsed < duration * 2) animation.current = requestAnimationFrame(update);
      else { locked.current = false; setSwitching(false); }
    };
    animation.current = requestAnimationFrame(update);
  };
  const start = async () => {
    if (locked.current) return;
    locked.current = true; setLaunching(true);
    try { await onStart(mode); } finally { locked.current = false; setLaunching(false); }
  };
  // Under its cover in 录制 the switch keeps the caption it had.
  const practiceSwitchLabel = word(rehearsal ? "button_screen_soloLiveDeckSelect_live" : "button_screen_soloLiveDeckSelect_practice");
  const recordSwitchLabel = recordMode ? "退出录制" : "录制";
  const difficulty = DIFFICULTY_LABEL_STYLE[metadata.difficulty];
  const original = new OriginalPrefabModel(prefabs.livePreparation);
  const difficultyNode = original.nodes.get(24)!;
  const model = new OriginalPrefabModel(PREPARATION, { nodes: {
    // Account consumption, clear records, remote MV downloads and 3D cut-in are not chart data.
    61: { active: false }, 93: { active: false }, 42: { active: false }, 40: { active: false },
    65: { active: false }, 12: { active: false }, 49: { active: false },
    // 录制开始 is written as 排练开始 is (the text label, not the live start art).
    2: { active: live }, 52: { active: live }, 48: { active: !live },
    // 演示模式设置 in 排练 (its balloon while auto play is on); in 录制 the same button is 录制设定, its balloon the quality.
    18: { active: practice || recordMode }, 14: { active: false }, 83: { active: recordMode || auto },
    // A recording is always auto play (no 自动演出 selector, 26); it has the MV when the MV switch (89) is on, as a
    // live does.
    26: { active: live }, 89: { active: (live || recordMode) && hasMv },
    24: { x: difficultyNode.position.x + difficulty.offsetX },
    // The switch's own grey-out cover while 录制 is on.
    [PRACTICE_SWITCH.cover]: { active: recordMode },
    69: { active: hasMv }, 100: { active: false },
    // The live boost setting: account data.
    28: { active: false },
    ...Object.fromEntries(original.prefab.nodes.filter(node => ["Star3DLiveIcon", "CountLabelRoot"].includes(node.name))
      .map(node => [node.id, { active: false }])),
    ...Object.fromEntries(original.prefab.nodes.filter(node => node.name === "SPIcon").map(node => [node.id, { active: hasSpecialNotes }])),
  }, components: {
    224: { mText: metadata.title, mEncoding: false }, 258: { mText: metadata.difficultyLevel },
    241: { mColor: rgba(difficulty.background) },
    242: { mText: metadata.difficulty, mEffectColor: rgba(difficulty.outline), mSpacingX: difficulty.spacing },
    230: { mText: word("word_liveStart") }, 283: { mText: recordMode ? "录制\n开始" : word("button_practiceLive_start") },
    [PRACTICE_SWITCH.label]: { mText: practiceSwitchLabel },
    [RECORD_SWITCH.label]: { mText: recordSwitchLabel },
    276: { mText: recordMode ? "录制设定" : word("button_demoPlaySetting_text") },
    284: { mText: recordMode ? `画质 ${recordingQuality}` : word("balloon_demoPlayOn_text") },
    246: { mText: `${word("word_autoLive")} ${word(auto ? "word_on" : "word_off")}`,
      mColor: rgba(auto ? source.livePreparation.autoLiveAppearance.selectedTextRgb : source.livePreparation.autoLiveAppearance.unselectedTextRgb) },
    264: { mSpriteName: auto ? source.livePreparation.autoLiveAppearance.selectedSprite : source.livePreparation.autoLiveAppearance.unselectedSprite },
  } });
  const mv = new OriginalPrefabModel(prefabs.preparationMv, { components: {
    // The uploaded video replaces the original selected-song MV title.
    10: { mText: metadata.title, mEncoding: false },
  } });
  // The original OFF view is separate from the selected MV view. 3D cut-in
  // controls are excluded because this editor only supplies an uploaded 2D MV.
  const mvOff = new OriginalPrefabModel(prefabs.preparationMvOff, {
    nodes: { 8: { active: false } }, components: { 28: { mText: word("word_off") } },
  });
  const mvMount = original.transform(104);
  const busy = switching || launching;
  // JP 10.2.0 live MV preparation capture: icon_switch has no resolved sprite,
  // no atlas replacement and no draw call. Keep its owning button functional.
  // Source: live-preparation-device-10-2-0/runtime.json (profile source identity).
  // A fully available MV is a status icon, not another playback toggle.
  const bindings = { omit: new Set([351, 251]), textures: {
    [RECORD_SWITCH.icon]: <img src={recordModeIcon} alt="" draggable={false}
      style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />,
  }, buttons: {
    226: { label: recordMode ? "录制开始" : word(practice ? "button_practiceLive_start" : "word_liveStart"),
      disabled: !resourcesReady, action: () => void start() },
    304: { label: "演出设置", disabled: !resourcesReady, action: onSettings },
    245: { label: word("word_autoLive"), selected: auto, role: "checkbox" as const,
      action: () => onModeChange({ ...mode, inputMode: auto ? "manual" : "auto" }) },
    305: recordMode ? { label: "录制设定", action: onRecordingSettings }
      : { label: word("dialog_demoPlaySelect_title"), action: () => setDemoOpen(true) },
    [PRACTICE_SWITCH.button]: { label: practiceSwitchLabel, disabled: recordMode, action: togglePractice },
    [RECORD_SWITCH.button]: { label: recordSwitchLabel, action: toggleRecord },
    355: { label: "切换 MV", disabled: !hasMv, action: () => onMvChange(!mvEnabled) },
  } };
  // Placed from the window's centre and clipped by the window, not the page region: the lower panel reaches the
  // screen's edges past StarUI's safe area, as in the original.
  return <UiPageViewport fullWindow><section aria-label="演出准备" inert={busy} style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
    <div className="original-prefab-origin" style={{ left: "var(--ui-page-window-center-x)", top: "var(--ui-page-window-center-y)" }}>
      <OriginalPrefabView model={model} root={67} />
      <OriginalPrefabView model={model} root={PRACTICE_SWITCH.root} bindings={bindings} />
      <OriginalPrefabView model={model} root={RECORD_SWITCH.root} bindings={bindings} />
      <div ref={animationRoot} className="original-prefab-origin" inert={busy}>
        <OriginalPrefabView model={model} root={19} bindings={bindings} />
        {(live || recordMode) && hasMv && <div className="original-prefab-origin" style={{ left: mvMount.x, top: -mvMount.y }}>
          <OriginalPrefabView model={mvEnabled ? mv : mvOff} />
        </div>}
      </div>
    </div>
    {/* Out of the page's design scale, which the dialog's own surface applies again. */}
    {createPortal(<DemoPlayDialog open={demoOpen} auto={auto} onClose={() => setDemoOpen(false)}
      onConfirm={enabled => onModeChange({ ...mode, inputMode: enabled ? "auto" : "manual" })} />, document.body)}
  </section></UiPageViewport>;
}
