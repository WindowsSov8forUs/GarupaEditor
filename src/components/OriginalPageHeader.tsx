import { useMemo } from "react";
import { originalAtlasFor, OriginalPrefabModel, ORIGINAL_PREFABS } from "./originalPrefabModel";
import { originalSpriteDrawingRect } from "./originalSpriteGeometry";
import { originalSurfaceRow } from "./useOriginalSurface";
import { OriginalPrefabView } from "./OriginalPrefabView";
import { OriginalHeaderMenuButton } from "./OriginalMenuParts";
import { UiProjectionProvider, useUiViewport, type UiProjectionName } from "./useUiViewport";
import { UiScaleOrigin, useUiProjectionStyle } from "./UiViewport";
import "./OriginalPageHeader.css";

const source = new OriginalPrefabModel(ORIGINAL_PREFABS.header!);
const left = source.nodeAt("LeftTop");
const menu = source.nodeAt("TopRightMenu/buttonMenu");
const menuSurface = source.componentAt(menu.id, "UISprite")!;
const menuWidth = menuSurface.data.mWidth, menuHeight = menuSurface.data.mHeight;
const top = -menu.position.y - menuHeight / 2;
const right = -menu.position.x - menuWidth / 2;
export const ORIGINAL_HEADER_MENU_BOUNDS = { width: menuWidth, height: menuHeight, top, right };
const headerHeight = -2 * menu.position.y;
const leftPrefab = source.subtree(left.id);
const titleBaseModel = new OriginalPrefabModel(leftPrefab);
const titleBaseSprite = source.componentAt(source.nodeAt("LeftTop/screenInfo/screenSubNameBase").id, "UISprite")!;
const titleBaseTransform = titleBaseModel.transform(titleBaseSprite.node);
// The sprite's drawn rect after atlas padding, i.e. the visible edge of the title base.
const titleBase = originalSpriteDrawingRect(titleBaseModel.rect(titleBaseSprite),
  originalSurfaceRow(originalAtlasFor(titleBaseSprite), titleBaseSprite.data.mSpriteName), titleBaseSprite.data.mType,
  titleBaseTransform.scaleX, titleBaseTransform.scaleY, false, false, titleBaseSprite.data.mDrawRegion ?? undefined);
/** Visible bottom edge of the title base (screenSubNameBase) below the header's safe-area top, in design px. */
export const ORIGINAL_HEADER_TITLE_BOTTOM = titleBase.y + titleBase.height;

/**
 * LeftTop and TopRightMenu share the host safe-area anchors; child offsets stay authored. The header takes the
 * projection of what it heads: the editor workspace's or the pages'.
 */
export function OriginalPageHeader({ projection = "page", section, title, onBack, showBack = true, menuOpen, onOpenMenu, headerActions }: {
  projection?: UiProjectionName;
  section: string; title: string; onBack?: () => void; showBack?: boolean; menuOpen: boolean; onOpenMenu(): void;
  headerActions?: import("react").ReactNode;
}) {
  const { scale, safeInsets } = useUiViewport(projection);
  const projectionStyle = useUiProjectionStyle(projection);
  const model = useMemo(() => new OriginalPrefabModel(leftPrefab, {
    nodes: {
      [source.nodeAt("LeftTop/screenInfo/tutorialButton").id]: { active: false },
      [source.nodeAt("LeftTop/buttonMoveBack").id]: { active: showBack },
    },
    components: { 135: { mText: section }, 139: { mText: title } },
  }), [section, title, showBack]);
  return <UiProjectionProvider value={projection}><header className="original-page-header"
    style={{ height: safeInsets.top + headerHeight * scale }}>
    <div className="original-page-header-left"
      style={{ ...projectionStyle, left: safeInsets.left, top: safeInsets.top }}>
      <UiScaleOrigin>
        <OriginalPrefabView model={model} bindings={{ buttons: { 180: { label: "返回", action: onBack } } }} />
      </UiScaleOrigin>
    </div>
    {headerActions && <div className="original-page-header-actions" style={{
      ...projectionStyle, right: safeInsets.right + (right + menuWidth + 12) * scale, top: safeInsets.top + top * scale,
      height: menuHeight * scale, display: "flex", alignItems: "center", gap: 10 * scale, pointerEvents: "auto",
    }}>{headerActions}</div>}
    <div className="original-page-header-menu" style={{
      ...projectionStyle, right: safeInsets.right + right * scale, top: safeInsets.top + top * scale,
    }}><OriginalHeaderMenuButton open={menuOpen} onClick={onOpenMenu} /></div>
  </header></UiProjectionProvider>;
}

/** The header's back button alone (its title hidden), at the header's place: for a window with no header of its own. */
export function OriginalBackButton({ onBack }: { onBack(): void }) {
  const { safeInsets } = useUiViewport();
  const model = useMemo(() => new OriginalPrefabModel(leftPrefab, {
    nodes: { [source.nodeAt("LeftTop/screenInfo").id]: { active: false } },
  }), []);
  return <div className="original-page-header-left" style={{ left: safeInsets.left, top: safeInsets.top }}>
    <UiScaleOrigin>
      <OriginalPrefabView model={model} bindings={{ buttons: { 180: { label: "返回", action: onBack } } }} />
    </UiScaleOrigin>
  </div>;
}
