/** Base64 of `bytes`. Encoded in chunks: one String.fromCharCode call cannot take a large file's bytes as arguments. */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * The bytes of a native command's binary response. They arrive as the response body (an ArrayBuffer); on Android
 * as base64 text; and as a number array when the webview blocks the IPC's own protocol and Tauri falls back.
 * Null for anything else.
 */
export function bytesFromIpc(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value as readonly number[]);
  if (typeof value === "string") {
    try { return decodeBase64(value); } catch { return null; }
  }
  return null;
}

export function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
