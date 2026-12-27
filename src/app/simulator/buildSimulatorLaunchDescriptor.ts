import { garupaBeatToAbsolutePosition } from "../../simulator/assembly/garupaChartConstruction";
import { projectDraft, type ChartProject } from "../../project/chartProject";
import { simulatorResourceRequirementsForSkin, withDefaultJudgeAtlas } from "../../simulator/public/settings";
import type { SimulatorLaunchConfig } from "../../simulator/public/contracts";
import { simulatorResourceRef, simulatorResourceSlot } from "./simulatorResourceBinding";
import { projectGarupaChart } from "../../project/projectChartAdapter";
import type { SimulatorOriginalSkinSettings } from "../../simulator/public/contracts";
import type { CardSelectionPreferences } from "../editorSettingsSnapshot";
import { resolveDisplayImageRef, resolveLightBackgroundRef } from "../../cards/cardLibrary";
import type { ApplicationResourceManager } from "../../resources/applicationResourceManager";
import { UserFacingError } from "../../services/userFacingError";
import {
  createResourceRef,
  type ResourceConsumerLease,
  type ResourceRef,
  type WorkspaceMediaDescriptor,
} from "../../resources/contracts";
import { buildSimulatorGarupaChart } from "./chartAdapter";
import { buildSimulatorPreAdaptedConfig, type SimulatorModeSelection } from "./preAdaptationContract";
import {
  encodeSimulatorLaunchTransportConfig,
  SIMULATOR_MEDIA_SLOTS,
  type SimulatorLaunchTransportDescriptor,
} from "./transportContracts";

export interface BuildSimulatorLaunchDescriptorInput extends SimulatorModeSelection {
  readonly judgementAdjustValue: number;
  readonly judgementAdjustValueB: number;
  readonly noteColor: boolean;
  readonly visibleTapLaneEffect: boolean;
  readonly mvDarkness: number;
  readonly longNoteLineBrightness: number;
  readonly lightModeBrightness: number;
  readonly suddenRate: number;
  readonly suddenLane: boolean;
  readonly skin: SimulatorOriginalSkinSettings;
  readonly masterGainPercent: number;

  readonly requestId: string;
  readonly manager: ApplicationResourceManager;
  readonly project: ChartProject;
  readonly mirror: boolean;
  readonly mvEnabled: boolean;
  readonly fps: 60 | 120;
  readonly noteSize: number;
  readonly noteSpeed: number;
  readonly hideFastSlow: boolean;
  readonly lightGraphicsMode: boolean;
  readonly hideCombo: boolean;
  readonly displayComboPosition: number;
  readonly syncLine: boolean;
  readonly allPerfectStatusDisplayMode: boolean;
  readonly bgmGainPercent: number;
  readonly seGainPercent: number;
  readonly requestedWindowWidth: number;
  readonly requestedWindowHeight: number;
  readonly cardPreferences?: CardSelectionPreferences;
}

export interface PreparedSimulatorLaunchDescriptor {
  readonly descriptor: SimulatorLaunchTransportDescriptor;
  readonly handoffLease: ResourceConsumerLease;
}


/**
 * Resolves display portrait and light-mode card background refs for simulator launch:
 * - display portrait: active card's derived portrait > user local display image > builtin default
 * - light-mode background: live only (rehearsal stays practice room); chart custom background > selected card > skin background
 */
export function resolveEffectiveLaunchCardRefs(
  manager: ApplicationResourceManager,
  cardPreferences: CardSelectionPreferences,
  sessionMode: "live" | "rehearsal",
  chartIllustBackground: ResourceRef | null,
): { readonly displayImageRef: ResourceRef; readonly lightBackgroundRef: ResourceRef | null } {
  return {
    displayImageRef: resolveDisplayImageRef(manager, cardPreferences),
    lightBackgroundRef: sessionMode === "live"
      ? (chartIllustBackground ?? resolveLightBackgroundRef(manager, cardPreferences))
      : null,
  };
}

export async function buildSimulatorLaunchDescriptor(
  input: BuildSimulatorLaunchDescriptorInput,
): Promise<PreparedSimulatorLaunchDescriptor> {
  const media = projectDraft(input.project).mediaRefs;
  const metadata = input.project.metadata;
  if (media.bgm === null) throw new UserFacingError("请先在「编辑信息」中导入歌曲音频后再开始演出。");
  const title = strictText(metadata.title, "歌曲名");
  const bandName = strictText(metadata.artist, "艺术家");
  const level = strictPositiveInteger(metadata.difficultyLevel, "谱面等级");
  const mvDelay = strictInt32(metadata.mvOffsetMs, "MV 延迟");
  const width = strictPositiveInteger(input.requestedWindowWidth, "窗口宽度");
  const height = strictPositiveInteger(input.requestedWindowHeight, "窗口高度");
  const chart = buildSimulatorGarupaChart(JSON.stringify(projectGarupaChart(input.project)), input.mirror);
  const commandNotes = input.project.chart.stageCommands?.map(({ id: _id, beat, ...action }) => {
    const position = garupaBeatToAbsolutePosition(beat);
    if (position.status !== "ok") throw new UserFacingError("指令拍位超出了演出范围，请检查指令谱后重试。");
    return Object.freeze({ ...action, absolutePosition: position.value });
  });
  let config: SimulatorLaunchConfig = buildSimulatorPreAdaptedConfig({
    sessionMode: input.sessionMode, inputMode: input.inputMode,
    judgementAdjustValue: input.judgementAdjustValue,
    judgementAdjustValueB: input.judgementAdjustValueB,
    noteColor: input.noteColor,
    visibleTapLaneEffect: input.visibleTapLaneEffect,
    mvDarkness: input.mvDarkness,
    longNoteLineBrightness: input.longNoteLineBrightness,
    lightModeBrightness: input.lightModeBrightness,
    suddenRate: input.suddenRate, suddenLane: input.suddenLane,
    skin: input.skin,
    masterGainPercent: input.masterGainPercent,

    fps: input.fps,
    noteSize: input.noteSize,
    noteSpeed: input.noteSpeed,
    hideFastSlow: input.hideFastSlow,
    lightGraphicsMode: input.lightGraphicsMode,
    hideCombo: input.hideCombo,
    displayComboPosition: input.displayComboPosition,
    syncLine: input.syncLine,
    allPerfectStatusDisplayMode: input.allPerfectStatusDisplayMode,
    bgmGainPercent: input.bgmGainPercent,
    seGainPercent: input.seGainPercent,
  }, {
    // The Simulator treats a chart with the #HABAHIRO Header as a multi-range (HAB) chart.
    chartMode: chart.some((item) => item.type === "Header") ? "habahiro" : "ordinary",
    backgroundMode: input.mvEnabled ? "mv" : "standard",
  });
  const cover = media.cover ?? requireRef("builtin/ui/default-cover");
  // BgManager.initPracticeMode binds the practice room (skinpractice/liveBG_normal) for every Practice.
  const stage = simulatorResourceRef(input.sessionMode === "rehearsal"
    ? "ingameskin/bgskin/skinpractice" : "ingameskin/bgskin/skin00");
  if (input.mvEnabled && media.mv === null) {
    throw new UserFacingError("当前工程没有可用的 MV，请关闭 MV 开关或先上传 MV。");
  }
  const mvResourceLeadIn = input.mvEnabled ? await bestdoriMovieLeadInMilliseconds(input.manager, media.mv!, mvDelay) : 0;
  const effectiveRefs = resolveEffectiveLaunchCardRefs(
    input.manager,
    input.cardPreferences ?? {},
    input.sessionMode,
    media.illustBackground,
  );
  const mediaBindings: Record<string, ResourceRef> = {
    [SIMULATOR_MEDIA_SLOTS.bgm]: media.bgm,
    [SIMULATOR_MEDIA_SLOTS.jacket]: cover,
    [SIMULATOR_MEDIA_SLOTS.stage]: stage,
    ...(input.mvEnabled ? { [SIMULATOR_MEDIA_SLOTS.mv]: media.mv! } : {}),
    ...(effectiveRefs.lightBackgroundRef !== null ? { [SIMULATOR_MEDIA_SLOTS.illustBackground]: effectiveRefs.lightBackgroundRef } : {}),
    [SIMULATOR_MEDIA_SLOTS.displayImage]: effectiveRefs.displayImageRef,
  };
  // One snapshot carries the media and every resource the resolved Skin needs; the Simulator only opens it.
  const launchBindings = (skin: SimulatorLaunchConfig["skin"]) => {
    const bindings = { ...mediaBindings };
    for (const requirement of simulatorResourceRequirementsForSkin(skin)) {
      bindings[simulatorResourceSlot(requirement.logicalResource)] = simulatorResourceRef(requirement.logicalResource);
    }
    return Object.freeze(bindings);
  };
  const initialBindings = launchBindings(config.skin);
  const refreshed = await input.manager.prepareCatalogForRefs("bestdori", Object.values(initialBindings));
  if (refreshed.status === "rejected") {
    throw new Error(`${refreshed.failure.capability}: ${refreshed.failure.boundary}`);
  }
  let snapshot = await input.manager.createSnapshotFromRefs(initialBindings);
  // CE.Result.onFinishedLoadJudgeAtlas: a selected (HABAHIRO or special) Judge atlas that does not load is replaced
  // by the default atlas. A platform outage is not a missing atlas and keeps the failure.
  const judge = config.skin.judge.logicalResource;
  if (snapshot.status === "rejected" && config.skin.judge.route !== "default" && judge !== null) {
    const judgeOnly = await input.manager.ensureAvailable(simulatorResourceRef(judge));
    if (judgeOnly.status === "rejected" && judgeOnly.failure.code !== "resource-platform-unavailable") {
      config = Object.freeze({ ...config, skin: withDefaultJudgeAtlas(config.skin) });
      snapshot = await input.manager.createSnapshotFromRefs(launchBindings(config.skin));
    }
  }
  if (snapshot.status === "rejected") {
    throw new Error(`${snapshot.failure.capability}: ${snapshot.failure.boundary}`);
  }
  const handoff = await input.manager.acquireSnapshot(snapshot.value.snapshotId);
  if (handoff.status === "rejected") {
    throw new Error(`${handoff.failure.capability}: ${handoff.failure.boundary}`);
  }
  const descriptor: SimulatorLaunchTransportDescriptor = Object.freeze({
    schemaVersion: 7,
    requestId: input.requestId,
    snapshotId: snapshot.value.snapshotId,
    chartJson: JSON.stringify(chart),
    isFullLength: metadata.isFullLength === true,
    presentation: Object.freeze({
      ...(commandNotes && { commandNotes: Object.freeze(commandNotes) }),
      song: Object.freeze({
        title,
        bandName,
        lyricist: null,
        composer: null,
        arranger: null,
      }),
      difficulty: Object.freeze({ type: metadata.difficulty, level }),
      mvEnabled: input.mvEnabled,
      mvMusicStartDelayMilliseconds: mvDelay,
      mvResourceLeadInMilliseconds: mvResourceLeadIn,
    }),
    config: encodeSimulatorLaunchTransportConfig(config),
    requestedWindow: Object.freeze({ width, height }),
  });
  return Object.freeze({ descriptor, handoffLease: handoff.value });
}

function requireRef(id: string): ResourceRef {
  const reference = createResourceRef(id);
  if (reference.status === "rejected") throw new Error(reference.failure.boundary);
  return reference.value;
}

export function createSimulatorLaunchRequestId(): string {
  if (typeof crypto === "undefined" || typeof crypto.randomUUID !== "function") {
    throw new Error("Simulator transport requires crypto.randomUUID; time/random fallback is forbidden.");
  }
  return `simulator-launch-${crypto.randomUUID()}`;
}

function strictText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) {
    throw new UserFacingError(`请先在「编辑信息」中填写有效的${label}（首尾不能留空）。`);
  }
  return value;
}

function strictPositiveInteger(value: unknown, label: string): number {
  const text = typeof value === "string" ? value : String(value);
  if (!/^[1-9][0-9]*$/.test(text)) throw new UserFacingError(`${label}必须为正整数。`);
  const numeric = Number(text);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) throw new UserFacingError("谱面等级或分辨率数值超出允许范围。");
  return numeric;
}

function strictInt32(value: unknown, label: string): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < -2147483648 || numeric > 2147483647) {
    throw new UserFacingError(`${label}必须是有效整数。`);
  }
  return numeric;
}

/**
 * Bestdori's official MP4 conversion is aligned to the BGM file: for a negative
 * musicStartDelayMilliseconds it prepends |delay| of black and silence that the
 * original movie does not have (measured against the MP4's own audio track).
 * The simulator keeps the original delay timing and starts the file after this lead-in.
 */
async function bestdoriMovieLeadInMilliseconds(
  manager: ApplicationResourceManager,
  ref: ResourceRef,
  musicStartDelayMilliseconds: number,
): Promise<number> {
  if (musicStartDelayMilliseconds >= 0) return 0;
  const resolved = await manager.ensureAvailable(ref);
  if (resolved.status === "rejected") throw new Error(`${resolved.failure.capability}: ${resolved.failure.boundary}`);
  if (resolved.value.origin !== "workspace") return 0;
  const { provenance } = resolved.value as WorkspaceMediaDescriptor;
  const official = provenance.kind === "network" && /^bestdori\/[a-z]+\/movie\/mv\//.test(provenance.sourceRef.id);
  return official ? -musicStartDelayMilliseconds : 0;
}
