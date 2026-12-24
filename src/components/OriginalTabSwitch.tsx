import { useMemo } from "react";
import { OriginalPrefabView } from "./OriginalPrefabView";
import { OriginalPrefabModel, ORIGINAL_PREFABS, originalRef, type OriginalData } from "./originalPrefabModel";

// The settings window's tab strip (RhythmGameSettingDialog Pages/SwitchTab): its bar (TabBase) and LockableTabButtons,
// split into subtrees so any number of equal tabs can span any width.
const source = new OriginalPrefabModel(ORIGINAL_PREFABS.rhythmgamesettingdialog!);
const basePrefab = source.subtree(source.nodeAt("Pages/SwitchTab").id);
const baseLayout = new OriginalPrefabModel(basePrefab);
const base = baseLayout.componentAt(baseLayout.nodeAt("SwitchTab/TabBase").id, "UISprite")!;
const sourceTabs = [...baseLayout.components.values()].filter(item => item.kind === "LockableTabButton")
  .sort((a, b) => a.data.tabIndex - b.data.tabIndex);
/** The authored gap between neighbouring tabs (their spacing less their width), in design px. */
const TAB_GAP = baseLayout.transform(sourceTabs[1]!.node).x - baseLayout.transform(sourceTabs[0]!.node).x
  - (baseLayout.components.get(originalRef(sourceTabs[0]!.data.tabSprite))!.data.mWidth as number);
const ACTIVE_LABEL = { r: 1, g: 59 / 255, b: 114 / 255, a: 1 };
const INACTIVE_LABEL = { r: 1, g: 1, b: 1, a: 1 };
const LABEL_PADDING = 16;

// Extract first, middle, and last tab subtrees once; inner tabs reuse the middle template.
const tabTemplates = [sourceTabs[0]!, sourceTabs[1]!, sourceTabs[sourceTabs.length - 1]!].map(tab => {
  const prefab = baseLayout.subtree(tab.node);
  const layout = new OriginalPrefabModel(prefab);
  return {
    prefab,
    rootId: tab.node,
    lockNodes: Object.fromEntries(
      [tab.data.lockSprite, tab.data.lockCoverSprite].map(ref => [layout.components.get(originalRef(ref))!.node, { active: false }]),
    ),
    spriteId: originalRef(tab.data.tabSprite),
    activeSprite: tab.data.tabActiveSpriteName as string,
    inactiveSprite: tab.data.tabDeactiveSpriteName as string,
    labelId: originalRef(tab.data.captionLabel),
    collider: layout.componentAt(tab.node, "BoxCollider2D"),
    buttonId: layout.componentAt(tab.node, "StarUIButton")!.id,
  };
});
const hiddenTabs = Object.fromEntries(sourceTabs.map(tab => [tab.node, { active: false }]));

/**
 * The settings window's tab strip with caller tabs, `width` wide: the bar and equal tabs across it, the outer ones
 * with the edge tab sprites and the inner ones with the middle tab sprites, as the source strip has them.
 */
export function OriginalTabSwitch<Key extends string>({ tabs, selected, onSelect, width, ariaLabel }: {
  tabs: readonly { key: Key; label: string }[]; selected: Key; onSelect(key: Key): void; width: number; ariaLabel: string;
}) {
  const count = tabs.length;
  const cell = width / count, tabWidth = cell - TAB_GAP;
  const barModel = useMemo(
    () => new OriginalPrefabModel(basePrefab, { nodes: hiddenTabs, components: { [base.id]: { mWidth: width } } }),
    [width],
  );
  const tabModels = useMemo(() => tabs.map((item, index) => {
    const template = index === 0 ? tabTemplates[0]! : index === count - 1 ? tabTemplates[2]! : tabTemplates[1]!;
    const active = item.key === selected;
    const components: Record<number, OriginalData> = {
      [template.spriteId]: { mSpriteName: active ? template.activeSprite : template.inactiveSprite, mWidth: tabWidth },
      [template.labelId]: { mText: item.label, mColor: active ? ACTIVE_LABEL : INACTIVE_LABEL,
        mWidth: Math.max(1, tabWidth - LABEL_PADDING), mMaxLineCount: 1 },
    };
    if (template.collider) components[template.collider.id] = { m_Size: { ...template.collider.data.m_Size, x: tabWidth } };
    const model = new OriginalPrefabModel(template.prefab, {
      nodes: { ...template.lockNodes, [template.rootId]: { x: -width / 2 + (index + 0.5) * cell } },
      components,
    });
    return { key: item.key, label: item.label, active, index, buttonId: template.buttonId, model };
  }), [tabs, count, selected, width, cell, tabWidth]);
  const box = barModel.rect(barModel.components.get(base.id)!);
  return <div role="tablist" aria-label={ariaLabel} style={{ position: "relative", flex: "0 0 auto", width: box.width, height: box.height }}>
    <div className="original-prefab-origin" style={{ left: -box.x, top: -box.y }}>
      <OriginalPrefabView model={barModel} />
      {tabModels.map(tab => (
        <OriginalPrefabView key={tab.key} model={tab.model} bindings={{
          buttons: { [tab.buttonId]: { label: tab.label, role: "tab", selected: tab.active,
            navigationIndex: tab.index, action: () => onSelect(tab.key) } },
        }} />
      ))}
    </div>
  </div>;
}
