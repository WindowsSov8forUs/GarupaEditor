import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useApplicationPresentation } from "../app/titleNavigation";
import { UiAuthoredSurface, useUiProjectionStyle } from "./UiViewport";
import { UiProjectionProvider } from "./useUiViewport";
export { useOriginalUiScale } from "./useUiViewport";
import { useModalLayer } from "./useModalLayer";
import { useModalTransition, type DialogMotion } from "./useModalTransition";
import { useOriginalDialogInput } from "./useOriginalDialogInput";
import { OriginalPrefabView, type OriginalViewBindings } from "./OriginalPrefabView";
import type { OriginalPrefabModel } from "./originalPrefabModel";

function OriginalAuthoredDialogInner({ open, model, bindings, onClose, onClosed, motion = "scale", busy = false, frameComponentId, coverAlpha, children, cameraOverlay }: {
  open: boolean; model: OriginalPrefabModel; bindings: OriginalViewBindings; onClose: () => void;
  onClosed?: () => void; motion?: DialogMotion; busy?: boolean; frameComponentId?: number; coverAlpha?: number; children?: ReactNode; cameraOverlay?: ReactNode;
}) {
  const [prepared, setPrepared] = useState(false);
  const dialogId = useId(), cameraRef = useRef<HTMLDivElement>(null);
  const transition = useModalTransition(open, motion, open && !prepared);
  const layer = useModalLayer(open, transition.mounted);
  useEffect(() => { if (!open && !transition.mounted) onClosed?.(); }, [open, transition.mounted, onClosed]);
  useLayoutEffect(() => {
    if (!transition.mounted) { setPrepared(false); return; }
    if (!open || prepared) return;
    const element = transition.transitionRef.current;
    if (!element) return;
    const check = () => {
      if (!element.querySelector('[data-original-surface-ready="false"]') &&
        !cameraRef.current?.querySelector('[data-original-surface-ready="false"]')) setPrepared(true);
    };
    const observer = new MutationObserver(check);
    observer.observe(element, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-original-surface-ready"] });
    if (cameraRef.current) observer.observe(cameraRef.current, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-original-surface-ready"] });
    check();
    return () => observer.disconnect();
  }, [open, prepared, transition.mounted, transition.transitionRef]);
  useOriginalDialogInput(transition.transitionRef, transition.mounted, onClose, !transition.shown || busy);
  // The dialog window is the root's "Window"; content views may nest their own (DownloadSizeView/Window).
  const windowNode = [...model.nodes.values()].find(node => node.name === "Window" && node.parent !== null &&
    model.nodes.get(node.parent)?.parent === null) ?? model.nodeAt("Window");
  const frame = frameComponentId === undefined ? model.componentAt(windowNode.id, "UISprite")!
    : model.components.get(frameComponentId)!;
  const title = [...model.components.values()].find(item => item.kind === "UILabel" && model.nodes.get(item.node)?.name === "Title");
  // A dialog is the pages' StarUI, wherever it is opened from (the editor workspace included).
  const pageStyle = useUiProjectionStyle("page");
  const presentation = useApplicationPresentation();
  if (!transition.mounted) return null;
  const ownsInput = transition.shown && !busy && layer.pointerEvents !== "none";
  const dialog = <UiProjectionProvider value="page"><div id={dialogId} ref={transition.transitionRef} className="modal-mask modal-transition-mask original-authored-mask"
    style={{ ...pageStyle, ...layer, ...transition.transitionStyle, ...(motion === "none" && coverAlpha !== undefined
      ? { "--original-dialog-alpha": open ? coverAlpha : 0 } : {}) } as CSSProperties} tabIndex={-1}>
    <div role="dialog" aria-modal="true"
      aria-label={title ? model.text(title) : undefined} aria-busy={!prepared} inert={!ownsInput}
      data-original-prefab={model.prefab.resource} data-motion={motion}
      style={{ visibility: prepared ? undefined : "hidden" }}>
      <UiAuthoredSurface className="original-authored-viewport" width={frame.data.mWidth} height={frame.data.mHeight}>
        <div className="original-authored-window" style={{ transform: motion === "slide-left"
          ? "translateX(calc(var(--original-dialog-x, -800) * 1px))"
          : "scale(var(--original-dialog-scale, 0))" }}>
          <OriginalPrefabView model={model} root={windowNode.id} bindings={bindings} />
          {children}
        </div>
      </UiAuthoredSurface>
    </div>
  </div>
    {cameraOverlay && createPortal(<div ref={cameraRef} data-original-camera-for={dialogId}
      style={{ position: "fixed", inset: 0, zIndex: Number(layer.zIndex) + 1, pointerEvents: "none",
        mixBlendMode: "plus-lighter" }}>{cameraOverlay}</div>, document.body)}
  </UiProjectionProvider>;
  // A translated page bounds even fixed masks. Keep title dialogs inside the title's keyboard scope.
  return presentation?.visible ? createPortal(dialog, document.body) : dialog;
}

export const OriginalAuthoredDialog = memo(OriginalAuthoredDialogInner);
