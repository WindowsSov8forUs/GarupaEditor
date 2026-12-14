import { normalizeSourcePng } from "../../resources/normalizeImagePng";
import type { ResourceConsumerLease } from "../../resources/contracts";
import type { SimulatorModuleLaunchRequest, SimulatorPresentationMvStoredFile } from "../../simulator/public/contracts";
import {
  decodeSimulatorLaunchTransportConfig,
  SIMULATOR_MEDIA_SLOTS,
  type SimulatorLaunchTransportDescriptor,
} from "./transportContracts";

export async function buildSimulatorLaunchRequest(
  descriptor: SimulatorLaunchTransportDescriptor,
  mediaLease: ResourceConsumerLease,
): Promise<SimulatorModuleLaunchRequest> {
  if (mediaLease.snapshotId !== descriptor.snapshotId) {
    throw new Error("Simulator media lease does not match the frozen transport snapshot.");
  }
  // The editor parsed and validated this chart before sending it; the Simulator's chart contract checks it again on
  // entry, so the window only decodes the JSON.
  const chart = JSON.parse(descriptor.chartJson) as SimulatorModuleLaunchRequest["chartData"]["chart"];
  const bgm = await readSingle(mediaLease, SIMULATOR_MEDIA_SLOTS.bgm);
  const jacketSource = await readSingle(mediaLease, SIMULATOR_MEDIA_SLOTS.jacket);
  const jacketPng = await normalizeJacketPng(jacketSource);
  const stagePng = await normalizeStagePng(await readStageBackdrop(mediaLease));
  const illustBackgroundPng = mediaLease.slots[SIMULATOR_MEDIA_SLOTS.illustBackground]
    ? await normalizeSourcePng(await readSingle(mediaLease, SIMULATOR_MEDIA_SLOTS.illustBackground), "custom background", null)
    : null;
  const mv = descriptor.presentation.mvEnabled
    ? Object.freeze({
        ...await readMovie(mediaLease),
        musicStartDelayMilliseconds: descriptor.presentation.mvMusicStartDelayMilliseconds,
        resourceLeadInMilliseconds: descriptor.presentation.mvResourceLeadInMilliseconds,
      })
    : null;
  return Object.freeze({
    chartData: Object.freeze({
      chart,
      bgm,
      isFullLength: descriptor.isFullLength,
    }),
    presentation: Object.freeze({
      song: Object.freeze({ ...descriptor.presentation.song }),
      difficulty: Object.freeze({ ...descriptor.presentation.difficulty }),
      jacketPng,
      displayImagePng: mediaLease.slots[SIMULATOR_MEDIA_SLOTS.displayImage]
        ? await normalizeSourcePng(await readSingle(mediaLease, SIMULATOR_MEDIA_SLOTS.displayImage), "display image", null) : null,
      stage: Object.freeze({ backdropPng: stagePng, illustBackgroundPng, commandNotes: descriptor.presentation.commandNotes }),
      mv,
    }),
    config: decodeSimulatorLaunchTransportConfig(descriptor.config),
  });
}

/**
 * The MV as the resource store's own file where the platform can hand it over without the page holding its
 * bytes; its digest is then the one the store recorded when it wrote the file. Otherwise the bytes.
 */
async function readMovie(lease: ResourceConsumerLease): Promise<{ bytes: Uint8Array } | { stored: SimulatorPresentationMvStoredFile }> {
  const files = lease.listFiles(SIMULATOR_MEDIA_SLOTS.mv);
  if (files.length !== 1) throw new Error(`Simulator media slot ${SIMULATOR_MEDIA_SLOTS.mv} requires exactly one file.`);
  const file = files[0]!;
  const stored = await lease.readStoredMovie(SIMULATOR_MEDIA_SLOTS.mv, file.logicalPath);
  if (stored !== null && stored.blob.size === file.integrity.byteLength) {
    return { stored: Object.freeze({ blob: stored.blob, sha256: file.integrity.sha256.toUpperCase(), container: stored.container }) };
  }
  return { bytes: await lease.readBytes(SIMULATOR_MEDIA_SLOTS.mv, file.logicalPath) };
}

async function readSingle(lease: ResourceConsumerLease, slot: string): Promise<Uint8Array> {
  const files = lease.listFiles(slot);
  if (files.length !== 1) throw new Error(`Simulator media slot ${slot} requires exactly one file.`);
  return lease.readBytes(slot, files[0]!.logicalPath);
}

async function readStageBackdrop(lease: ResourceConsumerLease): Promise<Uint8Array> {
  const files = lease.listFiles(SIMULATOR_MEDIA_SLOTS.stage);
  if (files.length === 1 && files[0]!.mediaType.startsWith("image/")) {
    return lease.readBytes(SIMULATOR_MEDIA_SLOTS.stage, files[0]!.logicalPath);
  }
  const liveBg = files.filter((file) => {
    if (!file.mediaType.startsWith("image/")) return false;
    const name = basename(file.logicalPath).toLocaleLowerCase("en-US");
    return name === "livebg.png" || name === "livebg_normal.png";
  });
  if (liveBg.length !== 1) {
    throw new Error("Default stage package requires exactly one evidenced provider liveBG.png or original liveBG_normal.png identity; ambiguous sets, aliases and nearest-name fallback are forbidden.");
  }
  return lease.readBytes(SIMULATOR_MEDIA_SLOTS.stage, liveBg[0]!.logicalPath);
}

async function normalizeJacketPng(bytes: Uint8Array): Promise<Uint8Array> {
  return normalizeSourcePng(bytes, "jacket", Object.freeze({ width: 360, height: 360 }));
}

async function normalizeStagePng(bytes: Uint8Array): Promise<Uint8Array> {
  return normalizeSourcePng(bytes, "stage backdrop", null);
}

function basename(path: string): string { return path.split("/").pop() ?? path; }
