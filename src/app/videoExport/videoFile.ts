import { invoke } from "@tauri-apps/api/core";
import type { StreamTargetChunk } from "mediabunny";
import { nativeByteChannelAvailable, uploadBytesNatively } from "../../nativeByteChannel";

/**
 * The file a video export writes, owned by the application (video_export.rs): each chunk the MP4 writer produces
 * goes there at its byte position, as a binary request body or, on Android, through the byte channel.
 */
export class VideoExportFile {
  private constructor(private readonly id: string) {}

  /** Opens the destination: on desktop the user picks it now, and null means they cancelled. */
  static async open(fileName: string): Promise<VideoExportFile | null> {
    const id = await invoke<string | null>("video_export_open", { fileName });
    return id === null ? null : new VideoExportFile(id);
  }

  /** Writes one chunk of the MP4 writer at its position. */
  async write(chunk: StreamTargetChunk): Promise<void> {
    if (nativeByteChannelAvailable()) {
      const uploadToken = await uploadBytesNatively(chunk.data);
      await invoke("video_export_write_upload", { id: this.id, position: chunk.position, uploadToken });
    } else {
      await invoke("video_export_write_bytes", chunk.data, {
        headers: { "x-export-id": this.id, "x-position": String(chunk.position) },
      });
    }
  }

  /** Publishes the video and returns its path (on Android, the staged copy for the system "save as"). */
  finish(): Promise<string> { return invoke<string>("video_export_finish", { id: this.id }); }

  async abort(): Promise<void> {
    try { await invoke("video_export_abort", { id: this.id }); } catch { /* the temporary file is all that remains */ }
  }
}
