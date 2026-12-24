import { useEffect, useState } from "react";
import type { EditorOptionSettings, WindowPreset } from "../chartCore";
import { OriginalGameSettingsModal } from "./OriginalGameSettingsModal";
import { GarupaEditorSettingsModal } from "./GarupaEditorSettingsModal";
import { OriginalAuthoredDialog } from "./OriginalAuthoredDialog";
import { OriginalMenuCell, originalMenuPositions, ORIGINAL_MENU_ITEMS, ORIGINAL_TITLE_MENU_ITEM, type OriginalMenuItem } from "./OriginalMenuParts";
import { OriginalPrefabModel, ORIGINAL_PREFABS } from "./originalPrefabModel";
import content from "../data/originalMenuContent.json";
import { useApplicationResourceManager } from "../resources/applicationResourceContext";

type AppSettingsModalProps = {
  open: boolean;
  onClose: () => void;
  windowPresetId: string;
  playbackWindowPresetId: string;
  playbackFps: number;
  playbackMvAlphaPercent: number;
  playbackAllPerfectStatusDisplayMode: boolean;
  windowPresets: readonly WindowPreset[];
  onWindowPresetIdChange: (value: string) => void;
  onPlaybackWindowPresetIdChange: (value: string) => void;
  onPlaybackFpsChange: (value: number) => void;
  onPlaybackMvAlphaPercentChange: (value: number) => void;
  onPlaybackAllPerfectStatusDisplayModeChange: (value: boolean) => void;
  onApplyWindowPreset: (presetId: string) => void;
  optionSettings: EditorOptionSettings;
  onApplyOptionSettings: (value: EditorOptionSettings) => boolean | void | Promise<boolean | void>;
  resourcesReady: boolean;
  onReturnToTitle?: () => void;
  /** 新建工程: called once the menu has closed. */
  onNewProject?: () => void;
  optionsOpen?: boolean; onOptionsClose?: () => void;
  onAccount: () => void;
  onSettingsError?: (message: string, unreachable?: boolean) => void;
};
const source = new OriginalPrefabModel(ORIGINAL_PREFABS.menulistdialog!);
const largeCellModel = new OriginalPrefabModel(ORIGINAL_PREFABS.largemenulistcell!);
const smallCellModel = new OriginalPrefabModel(ORIGINAL_PREFABS.smallmenulistcell!);
const LARGE_CELL_HEIGHT = largeCellModel.componentAt(largeCellModel.nodeAt("button").id, "UISprite")!.data.mHeight as number;
const SMALL_CELL_HEIGHT = smallCellModel.componentAt(smallCellModel.nodeAt("button").id, "UISprite")!.data.mHeight as number;
const windowNode = source.nodeAt("Window"), headerNode = source.nodeAt("Header"), closeNode = source.nodeAt("ButtonClose");
const scrollNode = source.nodeAt("ScrollWindow"), scrollerNode = source.nodeAt("ScrollWindow/scroller");
const gridNode = [...source.nodes.values()].find(node => node.transformId === 25)!;
const windowSprite = source.componentAt(windowNode.id, "UISprite")!;
const headerHeight = source.componentAt(headerNode.id, "UISprite")!.data.mHeight as number;
const closeHeight = source.componentAt(closeNode.id, "UISprite")!.data.mHeight as number;
const scroller = source.componentAt(scrollerNode.id, "UIWidget")!;
const headerY = source.transform(headerNode.id).y, closeY = source.transform(closeNode.id).y;
const gridY = source.transform(gridNode.id).y;
const scrollBarId = source.nodeAt("ScrollWindow/ScrollBar").id;
const menuModels = new Map<number, { model: OriginalPrefabModel; cellsRoot: { x: number; y: number } }>();

/**
 * Sizes the menu window symmetrically for the actual number of grid rows (row 0 uses large cells, rows 1+ use small cells),
 * keeping the header top inset, the close button bottom inset, and the gaps above/below the grid equal.
 */
function menuModelForRows(rows: number) {
  const count = Math.max(1, rows);
  const cached = menuModels.get(count);
  if (cached) return cached;
  const contentTop = gridY + content.layout.startY + LARGE_CELL_HEIGHT / 2;
  const contentBottom = count === 1
    ? gridY + content.layout.startY - LARGE_CELL_HEIGHT / 2
    : gridY + (content.layout.startY - content.layout.largeRowHeight - (count - 2) * content.layout.smallRowHeight) - SMALL_CELL_HEIGHT / 2;
  const gap = (headerY - headerHeight / 2) - contentTop;
  const closeTop = closeY + closeHeight / 2;
  const shift = ((contentBottom - gap) - closeTop) / 2;
  const built = new OriginalPrefabModel(source.prefab, {
    nodes: {
      [scrollBarId]: { active: false },
      [headerNode.id]: { y: headerNode.position.y - shift },
      [closeNode.id]: { y: closeNode.position.y + shift },
      [scrollNode.id]: { y: scrollNode.position.y - shift },
      [scrollerNode.id]: { y: scrollerNode.position.y + shift },
    },
    components: {
      [windowSprite.id]: { mHeight: (windowSprite.data.mHeight as number) - 2 * shift },
      [scroller.id]: { mHeight: (scroller.data.mHeight as number) - 2 * shift },
    },
  });
  const entry = { model: built, cellsRoot: built.transform(gridNode.id) };
  menuModels.set(count, entry);
  return entry;
}

export function AppSettingsModal(props: AppSettingsModalProps) {
  // Returning to the title waits for the menu to close.
  const [pendingTitle, setPendingTitle] = useState(false);
  const [pendingNewProject, setPendingNewProject] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [garupaSettingsOpen, setGarupaSettingsOpen] = useState(false);
  const resources = useApplicationResourceManager();
  const bestdoriIcon = resources.resolveBuiltinSlotUrl("ui.icon.bestdori");
  if (bestdoriIcon.status === "rejected") throw new Error(`${bestdoriIcon.failure.capability}: ${bestdoriIcon.failure.boundary}`);
  const settingsIcon = resources.resolveBuiltinSlotUrl("ui.icon.settings");
  if (settingsIcon.status === "rejected") throw new Error(`${settingsIcon.failure.capability}: ${settingsIcon.failure.boundary}`);
  useEffect(() => {
    if (!props.open) {
      setSettingsOpen(false);
      setGarupaSettingsOpen(false);
    }
  }, [props.open]);
  const items: OriginalMenuItem[] = [
    ...ORIGINAL_MENU_ITEMS.map(item => ({ ...item,
      action: () => setSettingsOpen(true),
    })),
    { key: "editor-garupa-settings", label: "GarupaEditor\n设置", image: settingsIcon.value, imageScale: 0.86,
      action: () => setGarupaSettingsOpen(true) },
    ...(props.onNewProject ? [{ key: "editor-new-project", label: "新建工程", icon: "icon_terms_of_service",
      action: () => { setPendingNewProject(true); props.onClose(); } }] : []),
    // Bestdori's icon fills its square; drawn as large as the original icon it replaces (icon_data_take_over shows
    // about 46×44 of its 53×52 box).
    { key: "editor-account", label: "Bestdori 账号", image: bestdoriIcon.value, imageScale: 0.86, action: props.onAccount },
    ...(props.onReturnToTitle ? [{ ...ORIGINAL_TITLE_MENU_ITEM,
      action: () => { setPendingTitle(true); props.onClose(); } }] : []),
  ];
  const rows = Math.max(1, Math.ceil(items.length / content.layout.columns));
  const { model, cellsRoot } = menuModelForRows(rows);
  const positions = originalMenuPositions(items);
  // Single rows centre across the window when fewer cells than columns; multi-row grids stay column-aligned.
  const rowOffsetX = Math.max(0, content.layout.columns - items.length) * content.layout.columnWidth / 2;
  return <>
    <OriginalAuthoredDialog open={props.open} model={model} onClose={props.onClose}
      onClosed={() => {
        if (pendingTitle) { setPendingTitle(false); props.onReturnToTitle?.(); }
        if (pendingNewProject) { setPendingNewProject(false); props.onNewProject?.(); }
      }}
      bindings={{ buttons: { 54: { action: props.onClose, label: model.text(model.components.get(51)!) } } }}>
      {items.map((item, index) => <div key={item.key} className="original-prefab-origin"
        data-original-menu-key={item.key}
        style={{ left: cellsRoot.x + rowOffsetX + positions[index]!.x, top: -cellsRoot.y - positions[index]!.y }}>
        <OriginalMenuCell item={item} large={positions[index]!.large} />
      </div>)}
    </OriginalAuthoredDialog>
    {props.resourcesReady && <OriginalGameSettingsModal
      open={(props.open && settingsOpen) || !!props.optionsOpen}
      onClose={() => { setSettingsOpen(false); props.onOptionsClose?.(); }}
      windowPresetId={props.windowPresetId}
      playbackWindowPresetId={props.playbackWindowPresetId}
      windowPresets={props.windowPresets}
      onWindowPresetIdChange={props.onWindowPresetIdChange}
      onPlaybackWindowPresetIdChange={props.onPlaybackWindowPresetIdChange}
      onApplyWindowPreset={props.onApplyWindowPreset}
      playbackFps={props.playbackFps}
      playbackMvAlphaPercent={props.playbackMvAlphaPercent}
      playbackAllPerfectStatusDisplayMode={props.playbackAllPerfectStatusDisplayMode}
      onPlaybackFpsChange={props.onPlaybackFpsChange}
      onPlaybackMvAlphaPercentChange={props.onPlaybackMvAlphaPercentChange}
      onPlaybackAllPerfectStatusDisplayModeChange={props.onPlaybackAllPerfectStatusDisplayModeChange}
      optionSettings={props.optionSettings}
      onApplyOptionSettings={props.onApplyOptionSettings}
      onSettingsError={props.onSettingsError}
    />}
    {props.resourcesReady && <GarupaEditorSettingsModal
      open={props.open && garupaSettingsOpen}
      onClose={() => setGarupaSettingsOpen(false)}
      optionSettings={props.optionSettings}
      onApplyOptionSettings={props.onApplyOptionSettings}
      windowPresetId={props.windowPresetId}
      playbackWindowPresetId={props.playbackWindowPresetId}
      windowPresets={props.windowPresets}
      onWindowPresetIdChange={props.onWindowPresetIdChange}
      onPlaybackWindowPresetIdChange={props.onPlaybackWindowPresetIdChange}
      onApplyWindowPreset={props.onApplyWindowPreset}
      onSettingsError={props.onSettingsError}
    />}
  </>;
}
