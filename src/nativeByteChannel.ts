import { invoke } from "@tauri-apps/api/core";

/*
 * The Android byte channel. That webview's IPC cannot carry a binary request body, so bytes sent with a command
 * were base64 text, encoded on the page's main thread. Where the webview can post an ArrayBuffer to the
 * application (MainActivity's GarupaBytes listener), a file goes that way instead, in pieces, into
 * <app data>/cache/uploads/<token>.bin; a command then names the token and the native side takes the file.
 */
type ByteChannel = {
  postMessage(message: ArrayBuffer): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

const PIECE_BYTES = 4 * 1024 * 1024;
const TOKEN_BYTES = 36;
const OFFSET_BYTES = 16;
const ACKNOWLEDGE_TIMEOUT_MS = 30_000;

const channel = (): ByteChannel | null => {
  const value = typeof window === "undefined" ? undefined : (window as unknown as { GarupaBytes?: ByteChannel }).GarupaBytes;
  return value && typeof value.postMessage === "function" ? value : null;
};

/** Whether files can be sent through the byte channel here (Android, with a webview that supports it). */
export function nativeByteChannelAvailable(): boolean { return channel() !== null; }

const waiting = new Map<string, { resolve(): void; reject(error: Error): void }>();
let listening = false;

function acknowledged(token: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(token);
      reject(new Error("byte channel did not answer"));
    }, ACKNOWLEDGE_TIMEOUT_MS);
    waiting.set(token, {
      resolve: () => { clearTimeout(timer); resolve(); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
  });
}

/**
 * Sends `bytes` through the byte channel and resolves with the token of the uploaded file. A command that is
 * given the token consumes the file; when no command will, discardUploadedFiles removes it. Throws when the
 * channel is unavailable or a piece is not acknowledged; what was written is then discarded.
 */
export async function uploadBytesNatively(bytes: Uint8Array): Promise<string> {
  const target = channel();
  if (target === null) throw new Error("byte channel is unavailable");
  if (!listening) {
    listening = true;
    // An answer is the token, a line break, and an error text that is empty on success.
    target.addEventListener("message", event => {
      if (typeof event.data !== "string") return;
      const at = event.data.indexOf("\n");
      const pending = waiting.get(at < 0 ? event.data : event.data.slice(0, at));
      if (!pending) return;
      waiting.delete(at < 0 ? event.data : event.data.slice(0, at));
      const error = at < 0 ? "" : event.data.slice(at + 1);
      if (error) pending.reject(new Error(error)); else pending.resolve();
    });
  }
  const token = crypto.randomUUID();
  const encoder = new TextEncoder();
  try {
    // An empty file is still one (empty) piece, so that the file exists.
    for (let offset = 0; offset === 0 || offset < bytes.byteLength; offset += PIECE_BYTES) {
      const piece = bytes.subarray(offset, Math.min(bytes.byteLength, offset + PIECE_BYTES));
      // A piece is its file's token, the offset it belongs at (decimal, zero-padded), then its bytes.
      const message = new Uint8Array(TOKEN_BYTES + OFFSET_BYTES + piece.byteLength);
      message.set(encoder.encode(token), 0);
      message.set(encoder.encode(String(offset).padStart(OFFSET_BYTES, "0")), TOKEN_BYTES);
      message.set(piece, TOKEN_BYTES + OFFSET_BYTES);
      const answer = acknowledged(token);
      target.postMessage(message.buffer);
      await answer;
    }
    return token;
  } catch (error) {
    await discardUploadedFiles([token]);
    throw error;
  }
}

/** Removes uploaded files that no command consumed. */
export async function discardUploadedFiles(tokens: readonly string[]): Promise<void> {
  if (tokens.length === 0) return;
  try { await invoke("discard_uploaded_files", { tokens }); } catch { /* the next start clears the directory */ }
}

/**
 * How `bytes` go with an Android command: uploaded through the byte channel (`uploadToken`), or, where the
 * channel is unavailable or fails, as base64 text made by `encode`.
 */
export async function sentBytes(bytes: Uint8Array, encode: (bytes: Uint8Array) => string):
  Promise<{ uploadToken: string } | { base64: string }> {
  if (nativeByteChannelAvailable() && bytes.byteLength > 0) {
    try { return { uploadToken: await uploadBytesNatively(bytes) }; } catch { /* base64 still delivers it */ }
  }
  return { base64: encode(bytes) };
}
