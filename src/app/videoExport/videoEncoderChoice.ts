import { invoke, isTauri } from "@tauri-apps/api/core";
import { appLog } from "../../logging/applicationLogger";

/** Which H.264 encoders take a size and frame rate: the graphics card's (hardware) and the browser's own (software). */
export interface VideoEncoderSupport {
  readonly hardware: boolean;
  readonly software: boolean;
}
export type VideoEncoderKind = "hardware" | "software";

const probes = new Map<string, Promise<VideoEncoderSupport>>();

/** Asks the WebView once per size and frame rate; the settings window and the recording share the answer. */
export function probeVideoEncoders(width: number, height: number, fps: number): Promise<VideoEncoderSupport> {
  const key = `${width}x${height}@${fps}`;
  let probe = probes.get(key);
  if (!probe) {
    // mediabunny loads with the first question, not with the editor.
    const ask = (hardwareAcceleration: "prefer-hardware" | "prefer-software") => import("mediabunny").then(({ canEncodeVideo, QUALITY_HIGH }) =>
      canEncodeVideo("avc", { width, height, frameRate: fps, quality: QUALITY_HIGH, hardwareAcceleration })).catch((error: unknown) => {
        appLog("warn", "video-export.encoder-probe-failed", { width, height, fps, hardwareAcceleration, error });
        return false;
      });
    probe = Promise.all([ask("prefer-hardware"), ask("prefer-software")]).then(([hardware, software]) => ({ hardware, software }));
    probes.set(key, probe);
  }
  return probe;
}


/**
 * The full names behind a recording's encoder, for the log: on Android the device, its chip and its H.264 encoders
 * (MainActivity's GarupaDevice); on desktop the CPU, the graphics adapters and the system's H.264 encoders
 * (video_encoder_hardware.rs). Null outside the app.
 */
export async function readEncoderHardware(): Promise<unknown> {
  const device = (window as unknown as { GarupaDevice?: { videoEncoders(): string } }).GarupaDevice;
  try {
    if (device && typeof device.videoEncoders === "function") return JSON.parse(device.videoEncoders());
    if (isTauri()) return await invoke("video_encoder_hardware");
  } catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) };
  }
  return null;
}

/**
 * The hardware report flattened to strings for the log (which keeps three levels): each adapter and encoder on one line.
 */
export function describeEncoderHardware(machine: unknown): unknown {
  if (!machine || typeof machine !== "object") return machine;
  const report = machine as { cpu?: string | null; adapters?: { name: string; vendorId: string }[];
    h264Encoders?: { name: string; hardware?: boolean; softwareOnly?: boolean; alias?: boolean; vendor?: string | null }[];
    device?: Record<string, unknown> };
  const encoders = report.h264Encoders?.map(item => `${item.name} [${[
    item.hardware === true ? "hardware" : item.hardware === false ? "software" : null,
    item.softwareOnly ? "software only" : null, item.alias ? "alias" : null, item.vendor ?? null,
  ].filter(Boolean).join(", ")}]`);
  if (report.device) {
    return { device: Object.entries(report.device).map(([key, value]) => `${key}=${String(value)}`).join(", "), h264Encoders: encoders };
  }
  return { ...report, adapters: report.adapters?.map(item => `${item.name} [${item.vendorId}]`), h264Encoders: encoders };
}

/** An encoder this device can record with, named in full: the chip or CPU it runs on and the encoder itself. */
export interface RecordingEncoderOption {
  readonly kind: VideoEncoderKind;
  readonly label: string;
}

interface DesktopHardware {
  cpu?: string | null;
  adapters?: { name: string; vendorId: string }[];
}
interface AndroidHardware {
  device?: { manufacturer?: string; model?: string; hardware?: string; socManufacturer?: string; socModel?: string };
  h264Encoders?: { name: string; hardware?: boolean; softwareOnly?: boolean; alias?: boolean }[];
}

/** The renderer WebGL draws with, as the browser names it (ANGLE's description on Windows). */
function webglRenderer(): string | null {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!gl) return null;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch {
    return null;
  }
}

// Shown names only: the log keeps what the system reported, unchanged.
/** Trademark marks and doubled spaces out: "Intel(R) Core(TM)" → "Intel Core". */
const tidy = (text: string) => text.replace(/\((?:R|TM|C)\)|[®™©]/gi, "").replace(/\s+/g, " ").trim();
/** Renderers that draw on the CPU: no graphics card to name. */
const SOFTWARE_RENDERER = /Basic Render Driver|SwiftShader|llvmpipe|softpipe/i;
/** "ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Laptop GPU (0x00002D19) Direct3D11 …, D3D11)" → the GPU's own name. */
export function cleanGpuName(renderer: string): string | null {
  const name = tidy(/^ANGLE \([^,]+, (.+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D.*)?, [^,]+\)$/i.exec(renderer)?.[1] ?? renderer);
  return name && !SOFTWARE_RENDERER.test(name) ? name : null;
}
/**
 * The CPU's model without its trimmings: "Intel(R) Core(TM) i7-10700K CPU @ 3.80GHz" → "Intel Core i7-10700K",
 * "AMD Ryzen 9 8945HS w/ Radeon 780M Graphics" → "AMD Ryzen 9 8945HS", "AMD Ryzen 7 5800X 8-Core Processor" → "AMD Ryzen 7 5800X".
 */
export const cleanCpuName = (name: string) => tidy(tidy(name)
  .replace(/\s+(?:w\/|with)\s+Radeon\b.*$/i, "")
  .replace(/\s*@\s*[\d.]+\s*[GM]Hz.*$/i, "")
  .replace(/(?:\s+\S+-Core)?\s+Processor$/i, "")
  .replace(/\bCPU\b/g, ""));
/** A build property as Android fills it in: "unknown" when the ROM leaves it unset. */
const known = (value: string | undefined) => value && !/^unknown$/i.test(value.trim()) ? value : undefined;
/**
 * The chip's maker and model, the maker once: "Qualcomm" + "Qualcomm SM8650" → "Qualcomm SM8650". A MediaTek board
 * name with no maker ("mt6833", what generic ROMs report) is named as MediaTek's.
 */
export function cleanAndroidChip(maker: string | undefined, model: string | undefined): string {
  const [first, second] = [tidy(known(maker) ?? ""), tidy(known(model) ?? "")];
  if (!first && /^mt\d{4}/i.test(second)) return `MediaTek ${second.toUpperCase()}`;
  return second.toLowerCase().startsWith(first.toLowerCase()) ? second : `${first} ${second}`.trim();
}
/** Android's own software codecs (Codec2 and the older OMX ones). */
const ANDROID_SOFTWARE = /^(c2\.android|OMX\.google)\./i;
/** "硬件编码（a，b）"; the kind alone when nothing is known. */
const labelled = (kind: string, ...details: (string | null | undefined)[]) => {
  const known = details.filter(Boolean);
  return known.length ? `${kind}（${known.join("，")}）` : kind;
};

/** Kind first, then what it runs on: the choice is hardware or software, the rest says which. */
export function encoderLabels(machine: unknown, renderer: string | null): Record<VideoEncoderKind, string> {
  const gpu = renderer ? cleanGpuName(renderer) : null;
  if (!machine || typeof machine !== "object") return { hardware: labelled("硬件编码", gpu), software: "软件编码" };
  const android = machine as AndroidHardware;
  if (android.device) {
    const device = android.device;
    const chip = known(device.socModel) ? cleanAndroidChip(device.socManufacturer, device.socModel)
      : cleanAndroidChip(device.manufacturer, device.hardware);
    const list = (android.h264Encoders ?? []).filter(item => !item.alias);
    const hardware = list.find(item => item.hardware ?? !ANDROID_SOFTWARE.test(item.name));
    const software = list.find(item => item.softwareOnly ?? ANDROID_SOFTWARE.test(item.name));
    return { hardware: labelled("硬件编码", chip, hardware?.name), software: labelled("软件编码", chip, software?.name) };
  }
  const desktop = machine as DesktopHardware;
  // The adapter WebGL draws on is the one the WebView encodes on.
  const adapter = renderer ? desktop.adapters?.find(item => renderer.includes(item.name)) : undefined;
  return {
    hardware: labelled("硬件编码", adapter ? tidy(adapter.name) : gpu),
    // Chromium's only software H.264 encoder (media/video/openh264_video_encoder.cc, present in WebView2), on the CPU.
    software: labelled("软件编码", "OpenH264", desktop.cpu ? cleanCpuName(desktop.cpu) : null),
  };
}

/** WebView2 and Android's WebView: Chromium, whose two H.264 encoders the preference picks between. */
const CHROMIUM = /\bChrome\//;
let encoderList: Promise<readonly RecordingEncoderOption[]> | null = null;
/** The encoders a recording can use on this device: those the WebView takes at the smallest size (asked once). */
export function listRecordingEncoders(): Promise<readonly RecordingEncoderOption[]> {
  encoderList ??= Promise.all([probeVideoEncoders(1280, 720, 60), readEncoderHardware()]).then(([support, machine]) => {
    const labels = encoderLabels(machine, webglRenderer());
    // WebKit (macOS, Linux) takes the hardware preference but encodes with the system's one encoder either way: one
    // choice, not two that write the same video.
    if (!CHROMIUM.test(navigator.userAgent)) {
      return support.hardware || support.software ? [{ kind: "hardware", label: labels.hardware }] : [];
    }
    return (["hardware", "software"] as const).filter(kind => support[kind]).map(kind => ({ kind, label: labels[kind] }));
  });
  return encoderList;
}

/**
 * Whether a choice can record at the size a probe was for. WebKit encodes with the system's one encoder whatever the
 * preference (its one choice, see listRecordingEncoders), so there either probe passing will do.
 */
export const encoderUsable = (kind: VideoEncoderKind, support: VideoEncoderSupport) =>
  CHROMIUM.test(navigator.userAgent) ? support[kind] : support.hardware || support.software;

/** The preference a choice is configured with: Chromium's two encoders by name; WebKit takes its own. */
export const encoderAcceleration = (kind: VideoEncoderKind): HardwareAcceleration =>
  !CHROMIUM.test(navigator.userAgent) ? "no-preference" : kind === "hardware" ? "prefer-hardware" : "prefer-software";

/** The saved choice when this device can use it, else the first it can; null when it can use none. */
export const effectiveRecordingEncoder = (saved: VideoEncoderKind, options: readonly RecordingEncoderOption[]) =>
  options.some(option => option.kind === saved) ? saved : options[0]?.kind ?? null;
