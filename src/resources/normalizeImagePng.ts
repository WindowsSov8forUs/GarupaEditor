export async function normalizeSourcePng(
  bytes: Uint8Array,
  label: string,
  fixedSize: Readonly<{ width: number; height: number }> | null,
): Promise<Uint8Array> {
  const source = inspectPng(bytes);
  const sizeMatches = fixedSize === null ||
    (source?.width === fixedSize.width && source.height === fixedSize.height);
  if (
    source !== null && sizeMatches && source.bitDepth === 8 && source.colorType === 6 && source.interlace === 0
  ) return Uint8Array.from(bytes);
  if (typeof createImageBitmap !== "function") {
    throw new Error(`Simulator ${label} conversion requires createImageBitmap; unsupported source images are not passed through.`);
  }
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }), {
    imageOrientation: "none",
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const width = fixedSize?.width ?? bitmap.width;
    const height = fixedSize?.height ?? bitmap.height;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`Simulator ${label} decoded dimensions are invalid.`);
    }
    return await renderToRgbaPng(
      width,
      height,
      label,
      (context) => context.drawImage(bitmap, 0, 0, width, height),
      fixedSize,
    );
  } finally {
    bitmap.close();
  }
}

export function requireRgbaPng(
  bytes: Uint8Array,
  label: string,
  fixedSize: Readonly<{ width: number; height: number }> | null,
): void {
  const profile = inspectPng(bytes);
  const wrongSize = fixedSize !== null && (profile?.width !== fixedSize.width || profile.height !== fixedSize.height);
  if (
    profile === null || profile.bitDepth !== 8 || profile.colorType !== 6 || profile.interlace !== 0 || wrongSize
  ) {
    const expected = fixedSize !== null ? ` at ${fixedSize.width}x${fixedSize.height}` : "";
    throw new Error(`Simulator ${label} must be a non-interlaced 8-bit RGBA PNG${expected}.`);
  }
}

export function inspectPng(bytes: Uint8Array): {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: number;
} | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 29 || signature.some((value, index) => bytes[index] !== value) ||
    readU32(bytes, 8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const width = readU32(bytes, 16);
  const height = readU32(bytes, 20);
  return width <= 0 || height <= 0 ? null : Object.freeze({
    width,
    height,
    bitDepth: bytes[24]!,
    colorType: bytes[25]!,
    interlace: bytes[28]!,
  });
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! * 0x1000000 + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!) >>> 0;
}

export async function renderToRgbaPng(
  width: number,
  height: number,
  label: string,
  draw: (context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) => void,
  fixedSize: Readonly<{ width: number; height: number }> | null = { width, height },
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`${label} dimensions are invalid.`);
  }
  let blob: Blob;
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: true });
    if (context === null) throw new Error(`Offscreen ${label} 2D context is unavailable.`);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.clearRect(0, 0, width, height);
    draw(context);
    blob = await canvas.convertToBlob({ type: "image/png" });
  } else if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (context === null) throw new Error(`${label} 2D context is unavailable.`);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.clearRect(0, 0, width, height);
    draw(context);
    blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => {
      if (value === null || value.size === 0) reject(new Error(`${label} PNG encoding failed.`));
      else resolve(value);
    }, "image/png"));
  } else {
    throw new Error(`No deterministic ${label} rendering surface is available.`);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  requireRgbaPng(bytes, label, fixedSize);
  return bytes;
}
