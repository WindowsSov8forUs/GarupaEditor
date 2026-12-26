import { useEffect, useRef, useState, type PointerEvent } from "react";
import { computeCenteredSquareCropRect, computeCoverCropRect, convertImageFileToRgbaPng } from "../../cards/cardImagePrep";
import { OriginalStepStepper } from "../OriginalFormParts";
import { OriginalButton } from "../OriginalUi";
import { StandardModal } from "../StandardModal";
import "./cards.css";

export interface CardCropModalProps {
  readonly open: boolean;
  readonly file: Blob | null;
  readonly onCancel: () => void;
  readonly onApply: (result: { readonly fullArtBytes: Uint8Array; readonly squareThumbBytes: Uint8Array }) => void;
}

const TARGET_FULL_W = 1334;
const TARGET_FULL_H = 1002;
const TARGET_THUMB = 180;
const AVATAR_GUIDE_HEIGHT_FRACTION = 0.78;

/** Interactive crop modal (裁剪卡面与头像 / 应用裁剪) with live pan + zoom before rasterizing to RGBA PNG. */
export function CardCropModal({ open, file, onCancel, onApply }: CardCropModalProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [natSize, setNatSize] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [zoomText, setZoomText] = useState("1");
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; startPanX: number; startPanY: number } | null>(null);

  useEffect(() => {
    if (!open || !file) {
      setPreviewUrl(null);
      setNatSize(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    setZoom(1);
    setZoomText("1");
    setPanX(0);
    setPanY(0);
    setError(null);
    return () => URL.revokeObjectURL(url);
  }, [open, file]);

  const setClampedZoom = (next: number) => {
    const clamped = Math.max(1, Math.min(3, Number(next.toFixed(2))));
    setZoom(clamped);
    setZoomText(String(clamped));
  };

  const cropRect = natSize
    ? computeCoverCropRect(natSize.width, natSize.height, TARGET_FULL_W, TARGET_FULL_H, { zoom, panX, panY })
    : null;

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!natSize) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startY: event.clientY, startPanX: panX, startPanY: panY };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage || !natSize || !cropRect) return;
    const rect = stage.getBoundingClientRect();
    const maxPanX = natSize.width - cropRect.sw;
    const maxPanY = natSize.height - cropRect.sh;
    if (maxPanX > 0 && rect.width > 0) {
      const dxSrc = -(event.clientX - drag.startX) * (cropRect.sw / rect.width);
      setPanX(Math.max(-1, Math.min(1, drag.startPanX + (dxSrc / (maxPanX / 2)))));
    }
    if (maxPanY > 0 && rect.height > 0) {
      const dySrc = -(event.clientY - drag.startY) * (cropRect.sh / rect.height);
      setPanY(Math.max(-1, Math.min(1, drag.startPanY + (dySrc / (maxPanY / 2)))));
    }
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleApply = async () => {
    if (!file || !natSize || applying) return;
    setApplying(true);
    setError(null);
    try {
      const fullRect = computeCoverCropRect(natSize.width, natSize.height, TARGET_FULL_W, TARGET_FULL_H, { zoom, panX, panY });
      const avatarRect = computeCenteredSquareCropRect(fullRect, AVATAR_GUIDE_HEIGHT_FRACTION);
      const [fullArtBytes, squareThumbBytes] = await Promise.all([
        convertImageFileToRgbaPng(file, "fullArt", { width: TARGET_FULL_W, height: TARGET_FULL_H }, fullRect),
        convertImageFileToRgbaPng(file, "squareThumb", { width: TARGET_THUMB, height: TARGET_THUMB }, avatarRect),
      ]);
      onApply({ fullArtBytes, squareThumbBytes });
    } catch {
      setError("图片裁剪失败，请确认图片格式有效后重试。");
    } finally {
      setApplying(false);
    }
  };

  const imgStyle = cropRect && natSize
    ? {
        width: `${(natSize.width / cropRect.sw) * 100}%`,
        height: `${(natSize.height / cropRect.sh) * 100}%`,
        left: `${(-cropRect.sx / cropRect.sw) * 100}%`,
        top: `${(-cropRect.sy / cropRect.sh) * 100}%`,
      }
    : undefined;

  return (
    <StandardModal
      open={open && file !== null}
      title="裁剪卡面与头像"
      cardClassName="card-library-modal"
      bodyClassName="card-library-body"
      onClose={onCancel}
      closeLabel="取消"
      closeDisabled={applying}
      actions={
        <OriginalButton tone="pink" disabled={applying || !natSize} onClick={() => void handleApply()}>
          {applying ? "处理中……" : "应用裁剪"}
        </OriginalButton>
      }
    >
      {error && <p className="card-detail-warn">{error}</p>}
      <div
        ref={stageRef}
        className="card-crop-stage"
        aria-label="拖动调整裁剪位置"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {previewUrl && (
          <img
            src={previewUrl}
            alt="裁剪预览"
            draggable={false}
            className="card-crop-stage-img"
            style={imgStyle}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNatSize({ width: img.naturalWidth, height: img.naturalHeight });
              }
            }}
          />
        )}
        <div className="card-crop-avatar-guide" style={{ height: `${AVATAR_GUIDE_HEIGHT_FRACTION * 100}%` }} aria-hidden="true" />
      </div>
      <div className="card-editor-row" style={{ justifyContent: "center" }}>
        <span style={{ fontSize: 12, color: "#5b4d56" }}>缩放比例</span>
        <OriginalStepStepper
          label="裁剪缩放"
          text={zoomText}
          canDecrease={zoom > 1}
          canIncrease={zoom < 3}
          onDecrease={() => setClampedZoom(zoom - 0.1)}
          onIncrease={() => setClampedZoom(zoom + 0.1)}
          editable={{
            value: zoomText,
            onChange: (raw) => {
              if (!/^\d*\.?\d*$/.test(raw)) return;
              setZoomText(raw);
              if (raw === "" || raw === ".") return;
              const parsed = Number(raw);
              if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 3) setZoom(Number(parsed.toFixed(2)));
            },
            onBlur: () => {
              if (zoomText === "" || zoomText === ".") {
                setZoomText(String(zoom));
                return;
              }
              const parsed = Number(zoomText);
              if (!Number.isFinite(parsed)) {
                setZoomText(String(zoom));
                return;
              }
              setClampedZoom(parsed);
            },
          }}
        />
        <OriginalButton
          tone="gray"
          className="card-btn-compact"
          onClick={() => { setClampedZoom(1); setPanX(0); setPanY(0); }}
        >
          恢复默认
        </OriginalButton>
      </div>
      <p className="card-detail-note" style={{ textAlign: "center" }}>
        ※拖动图片调整取景位置，虚线方框对应正方形头像裁剪范围。
      </p>
    </StandardModal>
  );
}
