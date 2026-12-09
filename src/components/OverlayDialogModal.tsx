import { memo } from "react";
import { OriginalButton } from "./OriginalUi";
import { StandardValueModal } from "./StandardModal";
import { createPortal } from "react-dom";

export type OverlayDialogTone = "info" | "warning" | "error";

export type OverlayDialogState = {
  tone: OverlayDialogTone;
  message: string;
};

type OverlayDialogModalProps = {
  dialog: OverlayDialogState | null;
  onConfirm: () => void;
  onCancel: () => void;
  /**
   * Where the dialog mounts (the window's body by default). A page shown as a mobile route layer, which shares the
   * editor's body, passes its own root so the dialog stays inside that layer, as in its desktop window.
   */
  container?: Element | null;
};

const OVERLAY_DIALOG_TITLES: Record<OverlayDialogTone, string> = {
  info: "提示",
  warning: "警告",
  error: "错误",
};

function OverlayDialogModalInner({
  dialog,
  onConfirm,
  onCancel,
  container,
}: OverlayDialogModalProps) {
  // Callers may live inside a scaled page or another dialog. Mount at the
  // window root so the error mask cannot inherit their transform or clipping.
  return createPortal(
    <StandardValueModal
      value={dialog}
      title={(renderedDialog) => OVERLAY_DIALOG_TITLES[renderedDialog.tone]}
      maskClassName="overlay-dialog-mask"
      // Confirmations may be raised from a drawer (fixed at z-index 100); keep them above it.
      layerOffset={100}
      cardClassName="overlay-dialog-card"
      hideCloseAction
      // Esc (and the Android back key) is the dialog's way out: 关闭 where it has one, 确定 where that is its only button.
      onClose={() => { if (dialog?.tone === "warning") onCancel(); else onConfirm(); }}
    >
      {(renderedDialog) => {
        const showCancel = renderedDialog.tone === "warning";
        return (
          <>
            <p className="overlay-dialog-message">{renderedDialog.message}</p>
            <div className="modal-actions is-centered overlay-dialog-actions">
              <OriginalButton tone="pink" type="button" className="app-settings-apply-button overlay-dialog-confirm-button" onClick={onConfirm}>
                <span className="btn-content">确定</span>
              </OriginalButton>
              {showCancel && (
                <OriginalButton tone="gray" type="button" className="app-settings-back-button overlay-dialog-cancel-button" onClick={onCancel}>
                  <span className="btn-content">关闭</span>
                </OriginalButton>
              )}
            </div>
          </>
        );
      }}
    </StandardValueModal>,
    container ?? document.body,
  );
}

export const OverlayDialogModal = memo(OverlayDialogModalInner);
