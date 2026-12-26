import { renderToRgbaPng } from "../resources/normalizeImagePng";

export interface CoverCropParams {
  readonly panX?: number; // -1..1
  readonly panY?: number; // -1..1
  readonly zoom?: number; // >= 1
}

export interface SourceCropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

/** Computes a cover-mode source crop rectangle clamped strictly inside `[0, srcW] × [0, srcH]`. */
export function computeCoverCropRect(
  srcWidth: number,
  srcHeight: number,
  targetWidth: number,
  targetHeight: number,
  crop: CoverCropParams = {},
): SourceCropRect {
  const safeZoom = Number.isFinite(crop.zoom) && (crop.zoom ?? 1) >= 1 ? (crop.zoom ?? 1) : 1;
  const panX = Math.max(-1, Math.min(1, Number.isFinite(crop.panX) ? (crop.panX ?? 0) : 0));
  const panY = Math.max(-1, Math.min(1, Number.isFinite(crop.panY) ? (crop.panY ?? 0) : 0));
  const targetRatio = targetWidth / targetHeight;
  const srcRatio = srcWidth / srcHeight;

  let baseW: number;
  let baseH: number;
  if (srcRatio > targetRatio) {
    baseH = srcHeight;
    baseW = srcHeight * targetRatio;
  } else {
    baseW = srcWidth;
    baseH = srcWidth / targetRatio;
  }
  const sw = Math.max(1, baseW / safeZoom);
  const sh = Math.max(1, baseH / safeZoom);
  const maxX = Math.max(0, srcWidth - sw);
  const maxY = Math.max(0, srcHeight - sh);
  const sx = (maxX / 2) * (1 + panX);
  const sy = (maxY / 2) * (1 + panY);
  return { sx, sy, sw, sh };
}

/** Computes a centered square sub-crop inside a full-art crop rectangle using the guide's height fraction. */
export function computeCenteredSquareCropRect(fullCrop: SourceCropRect, heightFraction: number): SourceCropRect {
  const side = Math.max(1, Math.min(fullCrop.sw, fullCrop.sh) * heightFraction);
  return {
    sx: fullCrop.sx + (fullCrop.sw - side) / 2,
    sy: fullCrop.sy + (fullCrop.sh - side) / 2,
    sw: side,
    sh: side,
  };
}

/** Converts any browser-decodable image file into a strict 8-bit non-interlaced RGBA PNG, optionally cropped to `sourceRect`. */
export async function convertImageFileToRgbaPng(
  file: Blob,
  label: string,
  targetSize: Readonly<{ width: number; height: number }> | null,
  sourceRect?: SourceCropRect,
): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const outW = targetSize?.width ?? bitmap.width;
    const outH = targetSize?.height ?? bitmap.height;
    return await renderToRgbaPng(
      outW,
      outH,
      label,
      (ctx) => {
        if (sourceRect) {
          ctx.drawImage(bitmap, sourceRect.sx, sourceRect.sy, sourceRect.sw, sourceRect.sh, 0, 0, outW, outH);
        } else if (targetSize) {
          const rect = computeCoverCropRect(bitmap.width, bitmap.height, outW, outH);
          ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, outW, outH);
        } else {
          ctx.drawImage(bitmap, 0, 0, outW, outH);
        }
      },
      targetSize,
    );
  } finally {
    bitmap.close();
  }
}

export function detectSupportedAudioMime(fileName: string, reportedType: string): string | null {
  const lowerType = reportedType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (lowerType === "audio/ogg" || lowerType === "audio/mpeg" || lowerType === "audio/wav" || lowerType === "audio/mp4") {
    return lowerType;
  }
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  return null;
}
