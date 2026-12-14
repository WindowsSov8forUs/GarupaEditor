import {
  AfterNoteType,
  ButtonType,
  FrontNoteType,
  GameNoteType,
  type NoteInformation,
} from "../chart/types";
import type {
  AutoLiveJudgementOwnership,
  AutoLiveJudgementRequest,
} from "../data/autoLiveJudgement";
import type {
  ManualJudgementData,
  OneFrameDataHandle,
  OneFrameDataPayload,
  OneFrameBusinessData,
  OneFrameJudgementBatch,
  OneFrameJudgementData,
  OneFrameJudgementEntry,
} from "../data/oneFrameData";
import {
  JudgeTiming,
  NoteResultType,
  type ManualJudgementCommitPlan,
  type ManualJudgementOwnership,
  type ManualJudgementRequest,
  type ManualJudgementTransaction,
} from "../data/manualJudgement";
import {
  integrityFailure,
  ok,
  type SimulatorResult,
} from "../result";
import { validateAutoLiveActivationGraph } from "../notes/noteTypes";
import { judgementGeometry, noteButtonTypes } from "../data/judgementGeometry";
import { hasContinuousNoteGeometry } from "../chart/noteGeometry";
import { isSlideGestureNode, slideFlickJudgeNoteType, slideGestureAfterType } from "../chart/slideFlickNodes";

const ONE_FRAME_CAPACITY = 5;

export interface OneFrameReflectPlan {
  readonly batch: OneFrameJudgementBatch;
}

export interface OneFrameJudgementBatchTransaction {
  readonly requestCount: number;
  commit(): SimulatorResult<void>;
  discard(): SimulatorResult<void>;
}

export interface OneFrameJudgementControllerSnapshot {
  readonly initialized: boolean;
  readonly capacity: 5;
  readonly queuedJudgementCount: number;
  readonly slots: readonly {
    readonly slot: number;
    readonly containerId: string;
    readonly isUse: boolean;
    readonly payload: OneFrameDataPayload | null;
  }[];
  readonly inUseContainerIds: readonly string[];
  readonly lastJudgementBatch: OneFrameJudgementBatch | null;
}

interface OneFrameDataContainer extends OneFrameDataHandle {
  readonly slot: number;
  readonly handle: OneFrameDataHandle;
  inUse: boolean;
  payload: OneFrameDataPayload | null;
}

export type AutoLiveJudgementOwner = (
  noteInformation: AutoLiveJudgementRequest["noteInformation"],
) => AutoLiveJudgementOwnership | null;

export type ManualJudgementOwner = (
  noteInformation: ManualJudgementRequest["noteInformation"],
) => ManualJudgementOwnership | null;

export type OneFrameBusinessOwner = (
  judgement: OneFrameJudgementData,
  source: NoteInformation,
) => SimulatorResult<OneFrameBusinessData>;

interface QueuedJudgement {
  readonly kind: "auto" | "manual";
  readonly payload: OneFrameDataPayload;
}

export class InGameOneFrameJudgementController {
  constructor(private readonly onJudgementPublished: (entry: OneFrameDataPayload) => void = () => {}) {}
  private initializedValue = false;
  private readonly containers: OneFrameDataContainer[] = [];
  private readonly ownedHandles = new WeakMap<OneFrameDataHandle, OneFrameDataContainer>();
  private lastJudgementBatchValue: OneFrameJudgementBatch | null = null;
  private nextReflectBatchIndex = 0;
  private autoLiveJudgementOwner: AutoLiveJudgementOwner | null = null;
  private manualJudgementOwner: ManualJudgementOwner | null = null;
  private businessOwner: OneFrameBusinessOwner | null = null;
  private pendingReflectPlan: OneFrameReflectPlan | null = null;
  private pendingBatchToken: object | null = null;
  private readonly queuedJudgements: QueuedJudgement[] = [];
  private queueCursor = 0;

  get isInitialized(): boolean {
    return this.initializedValue;
  }

  initialize(): SimulatorResult<void> {
    if (this.initializedValue) {
      return ok(undefined);
    }
    for (let index = 0; index < ONE_FRAME_CAPACITY; index += 1) {
      const handle = Object.freeze({ containerId: `one-frame:${index}` });
      const container: OneFrameDataContainer = {
        slot: index,
        containerId: handle.containerId,
        handle,
        inUse: false,
        payload: null,
      };
      this.containers.push(container);
      this.ownedHandles.set(handle, container);
    }
    this.initializedValue = true;
    return ok(undefined);
  }

  availableCapacity(): number {
    return this.initializedValue
      ? this.containers.filter((container) => !container.inUse).length
      : 0;
  }

  getUsableOneFrameData(): SimulatorResult<OneFrameDataHandle> {
    if (!this.initializedValue) {
      return integrityFailure(
        "one-frame.get-before-initialize",
        "InitOneFrameDataList must establish the fixed five controller-owned slots before acquisition.",
      );
    }
    const container = this.containers.find((candidate) => !candidate.inUse);
    if (container === undefined) {
      return integrityFailure(
        "one-frame.pool-exhausted",
        "All five native OneFrameData slots are in use; the sixth entry cannot resize, overwrite, or clamp the pool.",
      );
    }
    return ok(container.handle);
  }

  registerAutoLiveJudgementOwner(
    owner: AutoLiveJudgementOwner,
  ): SimulatorResult<void> {
    if (typeof owner !== "function") {
      return integrityFailure(
        "one-frame.invalid-judgement-owner",
        "The judgement owner must be the NoteManager-owned source resolver.",
      );
    }
    if (this.autoLiveJudgementOwner !== null) {
      return integrityFailure(
        "one-frame.judgement-owner-already-registered",
        "The controller accepts one NoteManager-owned judgement source and Multiple count resolver.",
      );
    }
    this.autoLiveJudgementOwner = owner;
    return ok(undefined);
  }

  registerManualJudgementOwner(
    owner: ManualJudgementOwner,
  ): SimulatorResult<void> {
    if (typeof owner !== "function" || this.manualJudgementOwner !== null) {
      return integrityFailure(
        "one-frame.invalid-or-duplicate-manual-owner",
        "The controller accepts exactly one NoteManager-owned manual judgement source resolver.",
      );
    }
    this.manualJudgementOwner = owner;
    return ok(undefined);
  }

  registerBusinessOwner(owner: OneFrameBusinessOwner): SimulatorResult<void> {
    if (typeof owner !== "function" || this.businessOwner !== null) {
      return integrityFailure(
        "one-frame.invalid-or-duplicate-business-owner",
        "The controller accepts one session-bound Score/Life business projection owner.",
      );
    }
    this.businessOwner = owner;
    return ok(undefined);
  }

  createManualJudgementTransaction(): ManualJudgementTransaction {
    const plans = new Map<ManualJudgementCommitPlan, {
      readonly payload: OneFrameDataPayload;
      committed: boolean;
    }>();
    let aborted = false;
    let finished = false;
    return {
      preflight: (request) => {
        if (aborted || finished || !this.initializedValue) {
          return integrityFailure(
            "one-frame.manual-transaction-closed",
            "A manual OneFrame preflight transaction cannot be reused after abort or finish.",
          );
        }
        const validation = this.validateManualJudgementRequest(request);
        if (validation.status !== "ok") {
          return validation;
        }
        const payload = this.prepareManualJudgementPayload(request);
        if (payload.status !== "ok") return payload;
        const plan: ManualJudgementCommitPlan = Object.freeze({
          manualJudgementPlan: true,
        });
        plans.set(plan, { payload: payload.value, committed: false });
        return ok(plan);
      },
      commit: (plan) => {
        const owned = plans.get(plan);
        if (aborted || finished || owned === undefined || owned.committed) {
          throw new Error("Manual OneFrame transaction received a foreign or repeated plan");
        }
        owned.committed = true;
        this.publishJudgements([{ kind: "manual", payload: owned.payload }]);
      },
      abort: () => {
        aborted = true;
        plans.clear();
      },
      finish: () => {
        if (aborted || finished || [...plans.values()].some((entry) => !entry.committed)) {
          throw new Error("Manual OneFrame transaction finished before every reserved plan committed");
        }
        finished = true;
        plans.clear();
      },
    };
  }

  preflightAutoLiveJudgementBatch(
    requests: readonly AutoLiveJudgementRequest[],
  ): SimulatorResult<OneFrameJudgementBatchTransaction> {
    return this.preflightJudgementBatch(requests, "auto", request => {
      const valid = this.validateAutoLiveJudgementRequest(request);
      return valid.status === "ok" ? this.prepareAutoLiveJudgementPayload(request) : valid;
    });
  }

  preflightManualJudgementBatch(
    requests: readonly ManualJudgementRequest[],
  ): SimulatorResult<OneFrameJudgementBatchTransaction> {
    return this.preflightJudgementBatch(requests, "manual", request => {
      const valid = this.validateManualJudgementRequest(request);
      return valid.status === "ok" ? this.prepareManualJudgementPayload(request) : valid;
    });
  }

  private preflightJudgementBatch<T extends AutoLiveJudgementRequest | ManualJudgementRequest>(
    requests: readonly T[], kind: QueuedJudgement["kind"],
    prepare: (request: T) => SimulatorResult<OneFrameDataPayload>,
  ): SimulatorResult<OneFrameJudgementBatchTransaction> {
    if (!this.initializedValue || this.pendingBatchToken !== null || this.pendingReflectPlan !== null ||
      !Array.isArray(requests) || requests.length === 0) {
      return integrityFailure("one-frame.invalid-submission-batch",
        "Judgement submission requires an initialized idle controller and a nonempty ordered request list.");
    }
    const entries: QueuedJudgement[] = [];
    const sources = new Set<string>();
    for (const request of requests) {
      const payload = prepare(request);
      if (payload.status !== "ok") return payload;
      const identity = `${payload.value.noteIndex}|${payload.value.phase}|${payload.value.absolutePosition}`;
      if (sources.has(identity)) {
        return integrityFailure("one-frame.duplicate-submission-source",
          "One submission cannot reserve the same scoring source, phase and position twice.");
      }
      sources.add(identity);
      entries.push({ kind, payload: payload.value });
    }
    const token = {};
    this.pendingBatchToken = token;
    const finish = (publish: boolean): SimulatorResult<void> => {
      if (this.pendingBatchToken !== token) {
        return integrityFailure("one-frame.invalid-submission-capability",
          "Only the pending judgement submission may publish or discard its prepared entries once.");
      }
      if (publish) this.publishJudgements(entries);
      this.pendingBatchToken = null;
      return ok(undefined);
    };
    return ok(Object.freeze({ requestCount: entries.length,
      commit: () => finish(true), discard: () => finish(false) }));
  }

  private publishJudgements(entries: readonly QueuedJudgement[]): void {
    for (const entry of entries) {
      this.queuedJudgements.push(entry);
      this.onJudgementPublished(entry.payload);
    }
    this.fillAvailableSlots();
  }

  private fillAvailableSlots(): void {
    for (const container of this.containers) {
      if (container.inUse || this.queueCursor === this.queuedJudgements.length) continue;
      const entry = this.queuedJudgements[this.queueCursor++]!;
      if (entry.kind === "manual") this.commitManualJudgementData(container, entry.payload);
      else {
        container.payload = entry.payload;
        container.inUse = true;
      }
    }
    if (this.queueCursor === this.queuedJudgements.length) {
      this.queuedJudgements.length = 0;
      this.queueCursor = 0;
    }
  }

  setupAutoLiveJudgement(
    request: AutoLiveJudgementRequest,
  ): SimulatorResult<void> {
    if (!this.initializedValue || this.pendingReflectPlan !== null) {
      return integrityFailure("one-frame.invalid-submission-batch",
        "Judgement submission requires an initialized controller outside a pending reflection.");
    }
    const validation = this.validateAutoLiveJudgementRequest(request);
    if (validation.status !== "ok") return validation;
    const payload = this.prepareAutoLiveJudgementPayload(request);
    if (payload.status !== "ok") return payload;
    this.publishJudgements([{ kind: "auto", payload: payload.value }]);
    return ok(undefined);
  }

  setupAutoLiveJudgementData(
    handle: OneFrameDataHandle,
    request: AutoLiveJudgementRequest,
  ): SimulatorResult<void> {
    const validation = this.validateAutoLiveJudgementRequest(request);
    if (validation.status !== "ok") return validation;
    const payload = this.prepareAutoLiveJudgementPayload(request);
    if (payload.status !== "ok") return payload;
    const container = handle !== null && typeof handle === "object"
      ? this.ownedHandles.get(handle)
      : undefined;
    if (container === undefined) {
      return integrityFailure(
        "one-frame.foreign-container",
        `Container ${String(handle?.containerId)} is not owned by this controller.`,
      );
    }
    return this.commitAutoLiveJudgementData(container, payload.value);
  }

  setupBusinessData(): SimulatorResult<void> {
    return integrityFailure(
      "one-frame.setup-business-data",
      "Gameplay projection is supplied only by the registered session owner during judgement setup; callers cannot inject a second payload.",
    );
  }

  existsOneFrameData(): boolean {
    return this.containers.some((container) => container.inUse);
  }

  collectOneFrameData(): readonly OneFrameDataHandle[] {
    return this.containers
      .filter((container) => container.inUse)
      .map((container) => container.handle);
  }

  preflightReflectOneFrameData(): SimulatorResult<OneFrameReflectPlan | null> {
    if (!this.initializedValue) {
      return integrityFailure(
        "one-frame.reflect-before-initialize",
        "ReflectOneFrameData requires the initialized fixed five-slot pool.",
      );
    }
    if (this.pendingReflectPlan !== null) {
      return integrityFailure(
        "one-frame.reflect-plan-already-pending",
        "Only one OneFrame reflection capability may be pending for the current container state.",
      );
    }
    if (!this.existsOneFrameData()) return ok(null);

    const entries: OneFrameJudgementEntry[] = [];
    for (const container of this.containers) {
      if (!container.inUse) continue;
      if (container.payload === null) {
        return integrityFailure(
          "one-frame.in-use-without-payload",
          `Slot ${container.slot} is marked IsUse without a confirmed Setup payload.`,
        );
      }
      entries.push(Object.freeze({
        slot: container.slot,
        containerId: container.containerId,
        ...container.payload,
        buttonTypes: Object.freeze([...container.payload.buttonTypes]),
        spanButtonTypes: Object.freeze([...container.payload.spanButtonTypes]),
      }));
    }

    const firstEntry = entries[0];
    if (firstEntry === undefined) {
      return integrityFailure(
        "one-frame.exists-without-entry",
        "ExistsOneFrameData cannot be true without at least one committed payload.",
      );
    }
    const batch: OneFrameJudgementBatch = Object.freeze({
      batchIndex: this.nextReflectBatchIndex,
      entries: Object.freeze(entries),
      entryCount: entries.length,
      addCombo: entries.reduce((sum, entry) => sum + entry.addCombo, 0),
      rawResult: firstEntry.rawResult,
      adjustedResult: firstEntry.adjustedResult,
      judgeTiming: firstEntry.judgeTiming,
    });
    const plan = Object.freeze({ batch });
    this.pendingReflectPlan = plan;
    return ok(plan);
  }

  commitReflectOneFrameData(
    plan: OneFrameReflectPlan,
  ): SimulatorResult<OneFrameJudgementBatch> {
    if (this.pendingReflectPlan !== plan) {
      return integrityFailure(
        "one-frame.invalid-reflect-capability",
        "Only the exact pending OneFrame reflection capability may commit.",
      );
    }
    for (const entry of plan.batch.entries) {
      const container = this.containers[entry.slot];
      if (container?.containerId !== entry.containerId ||
          !container.inUse || container.payload === null) {
        return integrityFailure(
          "one-frame.reflect-source-changed",
          "Every reserved OneFrame container must remain committed and unchanged until reflection commit.",
        );
      }
    }
    for (const container of this.containers) {
      if (container.inUse) {
        container.inUse = false;
        container.payload = null;
      }
    }
    this.pendingReflectPlan = null;
    this.nextReflectBatchIndex += 1;
    this.lastJudgementBatchValue = plan.batch;
    this.fillAvailableSlots();
    return ok(cloneBatch(plan.batch));
  }

  discardReflectOneFrameData(plan: OneFrameReflectPlan): SimulatorResult<void> {
    if (this.pendingReflectPlan !== plan) {
      return integrityFailure(
        "one-frame.invalid-reflect-discard-capability",
        "Only the exact pending OneFrame reflection capability may be discarded.",
      );
    }
    this.pendingReflectPlan = null;
    return ok(undefined);
  }

  reflectOneFrameData(): SimulatorResult<OneFrameJudgementBatch | null> {
    const planned = this.preflightReflectOneFrameData();
    if (planned.status !== "ok") return planned;
    if (planned.value === null) return ok(null);
    return this.commitReflectOneFrameData(planned.value);
  }

  getReflectOneFrameData(): OneFrameJudgementBatch | null {
    return this.lastJudgementBatchValue === null
      ? null
      : cloneBatch(this.lastJudgementBatchValue);
  }

  dispose(): void {
    this.pendingReflectPlan = null;
    this.pendingBatchToken = null;
    this.queuedJudgements.length = 0;
    this.queueCursor = 0;
    for (const container of this.containers) {
      container.inUse = false;
      container.payload = null;
    }
  }

  snapshot(): OneFrameJudgementControllerSnapshot {
    return {
      initialized: this.initializedValue,
      capacity: 5,
      queuedJudgementCount: this.queuedJudgements.length - this.queueCursor,
      slots: this.containers.map((container) => ({
        slot: container.slot,
        containerId: container.containerId,
        isUse: container.inUse,
        payload: container.payload === null
          ? null
          : { ...container.payload, buttonTypes: [...container.payload.buttonTypes],
            spanButtonTypes: [...container.payload.spanButtonTypes] },
      })),
      inUseContainerIds: this.collectOneFrameData().map(
        (container) => container.containerId,
      ),
      lastJudgementBatch: this.getReflectOneFrameData(),

    };
  }

  private prepareAutoLiveJudgementPayload(
    request: AutoLiveJudgementRequest,
  ): SimulatorResult<OneFrameDataPayload> {
    const ownership = this.manualJudgementOwner?.(request.noteInformation);
    const judgement: OneFrameJudgementData = Object.freeze({
      noteIndex: request.noteInformation.index,
      ...judgementGeometry(request.noteInformation, request.noteInformation.buttonTypesArray,
        ownership?.judgementLaneSpan ?? request.noteInformation.laneSpan,
        originalJudgementButtons(request, request.phase, ownership, true)),
      noteType: request.noteType,
      phase: request.phase,
      isSync: request.phase === "head" && ownership?.isSync === true,
      rawResult: 4,
      adjustedResult: 4,
      addCombo: 1,
      absolutePosition: request.absolutePosition,
      judgeTiming: 0,
      multipleDirectionalFlickNoteCount: judgementDirectionalCount(request, ownership),
    });
    const business = this.businessOwner?.(judgement, request.noteInformation) ?? null;
    if (business?.status === "integrity-failure") return business;
    const adjustedResult = business?.value.adjustedResult ?? judgement.adjustedResult;
    return ok(Object.freeze({
      ...judgement,
      adjustedResult,
      addCombo: adjustedResult >= NoteResultType.Great ? 1 : -1,
      ...(business === null ? {} : { business: business.value }),
    }));
  }

  private commitAutoLiveJudgementData(
    container: OneFrameDataContainer,
    payload: OneFrameDataPayload,
  ): SimulatorResult<void> {
    if (container.inUse || container.payload !== null) {
      return integrityFailure(
        "one-frame.container-already-staged",
        `Container ${container.containerId} already contains a committed OneFrameData payload.`,
      );
    }
    container.payload = payload;
    container.inUse = true;
    return ok(undefined);
  }

  private prepareManualJudgementPayload(
    request: ManualJudgementRequest,
  ): SimulatorResult<OneFrameDataPayload> {
    const ownership = this.manualJudgementOwner?.(request.noteInformation) ?? null;
    if (ownership === null) {
      return integrityFailure(
        "one-frame.manual-source-ownership-lost",
        "Manual business preflight requires the same NoteManager-owned source used by request validation.",
      );
    }
    const adjustedResult = request.rawResult;
    const phase = request.phase ?? "head";
    const buttonTypes = ownership.slideButtonTypes ??
      (phase === "tail"
        ? ownership.longAfterButtonTypes ?? request.noteInformation.buttonTypesArray
        : ownership.multipleDirectionalFlickButtonTypes ??
          request.noteInformation.buttonTypesArray);
    const judgement: ManualJudgementData = Object.freeze({
      noteIndex: request.noteInformation.index,
      ...judgementGeometry(request.noteInformation, buttonTypes, ownership.judgementLaneSpan ?? request.noteInformation.laneSpan,
        originalJudgementButtons(request, phase, ownership, false)),
      noteType: request.noteType,
      phase,
      isSync: phase === "head" && ownership.isSync,
      rawResult: request.rawResult,
      adjustedResult,
      addCombo: adjustedResult >= NoteResultType.Great ? 1 : -1,
      absolutePosition: request.absolutePosition,
      judgeTiming:
        adjustedResult === NoteResultType.Miss || adjustedResult === NoteResultType.Perfect
          ? JudgeTiming.None
          : request.rawTiming,
      multipleDirectionalFlickNoteCount: judgementDirectionalCount(request, ownership),
      ...(request.damageDivisor === undefined ? {} : { damageDivisor: request.damageDivisor }),
    });
    const business = this.businessOwner?.(judgement, request.noteInformation) ?? null;
    if (business?.status === "integrity-failure") return business;
    const projectedResult = business?.value.adjustedResult ?? judgement.adjustedResult;
    return ok(Object.freeze({
      ...judgement,
      adjustedResult: projectedResult,
      addCombo: projectedResult >= NoteResultType.Great ? 1 : -1,
      ...(business === null ? {} : { business: business.value }),
    }));
  }

  private commitManualJudgementData(
    container: OneFrameDataContainer,
    payload: OneFrameDataPayload,
  ): void {
    if (container.inUse || container.payload !== null) {
      throw new Error("Manual OneFrame preflight reservation changed before commit");
    }
    container.payload = payload;
    container.inUse = true;
  }

  private validateManualJudgementRequest(
    request: ManualJudgementRequest,
  ): SimulatorResult<void> {
    const source = request?.noteInformation;
    const ownership =
      source !== null && typeof source === "object" && this.manualJudgementOwner !== null
        ? this.manualJudgementOwner(source)
        : null;
    if (
      ownership === null ||
      source === null ||
      typeof source !== "object" ||
      !isClosedManualRequest(source, request, ownership) ||
      !Number.isInteger(request.rawResult) ||
      request.rawResult < NoteResultType.Miss ||
      request.rawResult > NoteResultType.Perfect ||
      !Number.isInteger(request.rawTiming) ||
      request.rawTiming < JudgeTiming.None ||
      request.rawTiming > JudgeTiming.Slow ||
      !isOwnedDamageDivisor(source, request, ownership) ||
      (request.rawResult === NoteResultType.Perfect && request.rawTiming !== JudgeTiming.None) ||
      (request.rawResult >= NoteResultType.Bad &&
        request.rawResult <= NoteResultType.Great &&
        request.rawTiming === JudgeTiming.None) ||
      !Array.isArray(source.buttonTypesArray) ||
      source.buttonTypesArray.length === 0
    ) {
      return integrityFailure(
        "one-frame.invalid-manual-payload",
        "Manual Setup accepts only the NoteManager-owned source and its family-derived result, timing, note type, position and Multiple count projection.",
      );
    }
    return ok(undefined);
  }

  private validateAutoLiveJudgementRequest(
    request: AutoLiveJudgementRequest,
  ): SimulatorResult<void> {
    const ownership =
      request?.noteInformation !== undefined && this.autoLiveJudgementOwner !== null
        ? this.autoLiveJudgementOwner(request.noteInformation)
        : null;
    return validateAutoLiveJudgementRequest(request, ownership);
  }
}

/**
 * OneFrameData.buttonTypes where the original's array differs from the judged span:
 * - Multiple directional front (JudgeNoteType 10): judgeFrontNote packs the hit note's own
 *   ButtonTypes in manual play, and in auto play the single getEffectButton lane (a left group's
 *   rightmost member, a right group's leftmost).
 * - Long multiple directional end (7): NoteLong.judgeAfterNote packs the root's ButtonTypesArray;
 *   the end's Add members are never appended to it.
 * - Slide multiple directional end (7): NoteSlide.afterNoteJudge packs the end node's
 *   ButtonTypesArray, which setupSlideNoteSet extends with the end's Add members.
 */
function originalJudgementButtons(request: AutoLiveJudgementRequest | ManualJudgementRequest, phase: string | undefined,
  ownership: ManualJudgementOwnership | null | undefined, autoPlay: boolean): readonly number[] | undefined {
  const note = request.noteInformation;
  // Timeout Misses: NoteLong (execOverWaitState / execOverStopState) packs the root's own array
  // for both LongMiss frames; a Multiple Directional member's onMiss packs its own array.
  if (request.noteType === 1 && note.fireNoteType === FrontNoteType.Long) return noteButtonTypes(note);
  if (request.noteType === 0 && note.fireNoteType === FrontNoteType.MultipleDirectionalFlick) return noteButtonTypes(note);
  if (request.noteType === 7 && phase === "tail" && note.fireNoteType === FrontNoteType.Long) return noteButtonTypes(note);
  if (request.noteType === 7 && phase === "tail" && ownership?.slidePhase === "tail" && ownership.slideButtonTypes !== null) {
    // A projected member off lanes 0..6 has no GamePlayButton and adds no ButtonType, as in noteButtonTypes.
    return ownership.slideButtonTypes.filter(button =>
      button >= ButtonType.Button_00_BMS_1P_SC && button <= ButtonType.Button_06_BMS_1P_06);
  }
  if (request.noteType !== 10 || (phase ?? "head") !== "head" || note.fireNoteType !== FrontNoteType.MultipleDirectionalFlick) {
    return undefined;
  }
  if (!autoPlay) return noteButtonTypes(note);
  const group = ownership?.multipleDirectionalFlickButtonTypes ?? [];
  const span = ownership?.judgementLaneSpan ?? (group.length === 0 ? undefined
    : { start: Math.min(...group), end: Math.max(...group) });
  if (span === undefined) return undefined;
  const lane = note.gameNoteType === GameNoteType.DirectionalFlickLeft ? span.end : span.start;
  // A projected lane off the playable 0..6 has no GamePlayButton receiver.
  return Number.isInteger(lane) && lane >= ButtonType.Button_00_BMS_1P_SC && lane <= ButtonType.Button_06_BMS_1P_06 ? [lane] : [];
}

function judgementDirectionalCount(request: AutoLiveJudgementRequest | ManualJudgementRequest,
  ownership: ManualJudgementOwnership | null | undefined): number {
  // A Slide Multiple-Directional family counts its owned judgement span, at the
  // last node as in the original and at a gesture node (extension) alike.
  return request.noteType === 7 && ownership?.slidePhase != null
    ? ownership.judgementLaneSpan?.width ?? ownership.slideButtonTypes!.length
    : request.multipleDirectionalFlickNoteCount ?? 0;
}

function isOwnedDamageDivisor(
  source: ManualJudgementRequest["noteInformation"],
  request: ManualJudgementRequest,
  ownership: ManualJudgementOwnership,
): boolean {
  if (request.damageDivisor === undefined) return true;
  if (request.rawResult !== NoteResultType.Miss) return false;
  return request.damageDivisor === 2
    ? source.fireNoteType === FrontNoteType.Long && request.noteType === 1
    : request.damageDivisor === 5 && ownership.slidePhase === "intermediate";
}

function isClosedManualRequest(
  source: ManualJudgementRequest["noteInformation"],
  request: ManualJudgementRequest,
  ownership: ManualJudgementOwnership,
): boolean {
  const phase = request.phase ?? "head";
  const expectedMultipleCount = ownership.multipleDirectionalFlickNoteCount;
  const expectedMultipleButtons = ownership.multipleDirectionalFlickButtonTypes;
  if (source.fireNoteType === FrontNoteType.MultipleDirectionalFlick) {
    // NoteMultipleDirectionalFlick.onMiss emits one GameNoteType 0 Miss.
    if (request.rawResult === NoteResultType.Miss) {
      return phase === "head" && request.noteType === 0 &&
        request.absolutePosition === source.absolutePos &&
        request.multipleDirectionalFlickNoteCount === undefined &&
        expectedMultipleCount !== null;
    }
    return phase === "head" &&
      request.noteType === 10 &&
      request.absolutePosition === source.absolutePos &&
      isOwnedButtonGroup(
        request.multipleDirectionalFlickNoteCount,
        expectedMultipleCount,
        expectedMultipleButtons,
      ) || phase === "head" && request.noteType === 10 &&
        request.absolutePosition === source.absolutePos && request.multipleDirectionalFlickNoteCount === expectedMultipleCount &&
        ownership.multipleDirectionalMembers !== undefined && ownership.multipleDirectionalMembers.includes(source) &&
        ownership.multipleDirectionalMembers.length === expectedMultipleCount && ownership.multipleDirectionalMembers.every(member =>
          member.laneSpan !== undefined && member.laneSpan.end === member.laneSpan.start && Number.isFinite(member.laneSpan.start));
  }
  if (ownership.slidePhase !== null) {
    const allowedTypes = ownership.slideAllowedNoteTypes;
    const buttons = ownership.slideButtonTypes;
    return phase === ownership.slidePhase &&
      Array.isArray(allowedTypes) &&
      allowedTypes.includes(request.noteType) &&
      request.absolutePosition === ownership.slideAbsolutePosition &&
      Array.isArray(buttons) &&
      buttons.length > 0 &&
      request.multipleDirectionalFlickNoteCount === undefined;
  }
  if (source.fireNoteType === FrontNoteType.Long) {
    if (expectedMultipleCount !== null || expectedMultipleButtons !== null) {
      return false;
    }
    if (phase === "head") {
      return (
        (request.noteType === 4 && request.rawResult !== NoteResultType.Miss) ||
        (request.noteType === 1 && request.rawResult === NoteResultType.Miss)
      ) &&
        request.absolutePosition === source.absolutePos &&
        request.multipleDirectionalFlickNoteCount === undefined;
    }
    const longButtons = ownership.longAfterButtonTypes;
    const expectedLongCount = ownership.longAfterMultipleCount;
    // NoteLong Miss frames use GameNoteType 1 for every after-note family.
    if (request.noteType === 1) {
      return request.rawResult === NoteResultType.Miss &&
        request.absolutePosition === ownership.longAfterAbsolutePosition &&
        Array.isArray(longButtons) &&
        longButtons.length > 0 &&
        request.multipleDirectionalFlickNoteCount === undefined;
    }
    return request.noteType === ownership.longAfterNoteType &&
      request.absolutePosition === ownership.longAfterAbsolutePosition &&
      Array.isArray(longButtons) &&
      longButtons.length > 0 &&
      (request.noteType === 7
        ? isOwnedButtonGroup(
            request.multipleDirectionalFlickNoteCount,
            expectedLongCount,
            longButtons,
          )
        : request.multipleDirectionalFlickNoteCount === undefined &&
          expectedLongCount === null);
  }
  if (
    phase !== "head" ||
    request.multipleDirectionalFlickNoteCount !== undefined ||
    expectedMultipleCount !== null ||
    expectedMultipleButtons !== null ||
    ownership.longAfterAbsolutePosition !== null ||
    ownership.longAfterNoteType !== null ||
    ownership.longAfterButtonTypes !== null ||
    ownership.longAfterMultipleCount !== null ||
    ownership.slidePhase !== null ||
    ownership.slideAllowedNoteTypes !== null ||
    ownership.slideAbsolutePosition !== null ||
    ownership.slideButtonTypes !== null ||
    request.absolutePosition !== source.absolutePos
  ) {
    return false;
  }
  if (request.rawResult === NoteResultType.Miss && request.noteType === 0) {
    return (
      source.fireNoteType === FrontNoteType.Normal ||
      source.fireNoteType === FrontNoteType.Flick ||
      source.fireNoteType === FrontNoteType.DirectionalFlick
    );
  }
  return (
    (source.fireNoteType === FrontNoteType.Normal && request.noteType === 0) ||
    (source.fireNoteType === FrontNoteType.Flick && request.noteType === 3) ||
    (source.fireNoteType === FrontNoteType.DirectionalFlick && request.noteType === 9)
  );
}

function isOwnedButtonGroup(
  requestedCount: number | undefined,
  expectedCount: number | null,
  expectedButtons: readonly number[] | null,
): boolean {
  return Number.isInteger(requestedCount) &&
    requestedCount === expectedCount &&
    requestedCount > 0 &&
    Array.isArray(expectedButtons) &&
    expectedButtons.length === expectedCount &&
    new Set(expectedButtons).size === expectedButtons.length &&
    expectedButtons.every((button) =>
      Number.isInteger(button) &&
      button >= ButtonType.Button_00_BMS_1P_SC &&
      button <= ButtonType.Button_15_BMS_2P_SC);
}

function validateAutoLiveJudgementRequest(
  request: AutoLiveJudgementRequest,
  ownership: AutoLiveJudgementOwnership | null,
): SimulatorResult<void> {
  if (!isClosedAutoLiveJudgementRequest(request, ownership)) {
    return integrityFailure(
      "one-frame.invalid-auto-live-payload",
      "Auto Live Setup accepts only the closed owner-generated note identity, phase, note type, position and Multiple callback-count combinations before committing IsUse and payload state.",
    );
  }
  return ok(undefined);
}

function isClosedAutoLiveJudgementRequest(
  request: AutoLiveJudgementRequest,
  ownership: AutoLiveJudgementOwnership | null,
): boolean {
  if (
    ownership === null ||
    request === null ||
    typeof request !== "object" ||
    request.noteInformation === null ||
    typeof request.noteInformation !== "object" ||
    !Number.isInteger(request.noteInformation.index) ||
    request.noteInformation.index < 0 ||
    request.noteInformation.index > 0x7fffffff ||
    request.noteInformation.isInvisible ||
    (!hasContinuousNoteGeometry(request.noteInformation) && (
    request.noteInformation.buttonType < ButtonType.Button_00_BMS_1P_SC ||
    request.noteInformation.buttonType > ButtonType.Button_15_BMS_2P_SC ||
    !Array.isArray(request.noteInformation.buttonTypes) ||
    !Array.isArray(request.noteInformation.buttonTypesArray) ||
    request.noteInformation.buttonTypesArray.length === 0 ||
    !request.noteInformation.buttonTypesArray.includes(
      request.noteInformation.buttonType,
    ) ||
    new Set(request.noteInformation.buttonTypesArray).size !==
      request.noteInformation.buttonTypesArray.length ||
    request.noteInformation.buttonTypes.length !==
      request.noteInformation.buttonTypesArray.length ||
    request.noteInformation.buttonTypes.some(
      (button, index) => button !== request.noteInformation.buttonTypesArray[index],
    ) ||
    request.noteInformation.buttonTypesArray.some((button) =>
      !Number.isInteger(button) ||
      button < ButtonType.Button_00_BMS_1P_SC ||
      button > ButtonType.Button_15_BMS_2P_SC)
    )) ||
    !Number.isInteger(request.noteType) ||
    !Number.isInteger(request.multipleDirectionalFlickNoteCount) ||
    !Number.isFinite(request.absolutePosition)
  ) {
    return false;
  }

  const source = request.noteInformation;
  const expectedMultipleDirectionalCount =
    ownership.multipleDirectionalFlickNoteCount;
  // Gesture head/intermediate (extension): the original Slide tail types (8 for Miss).
  if (request.phase !== "tail" && isSlideGestureNode(source)) return request.phase === (source.isSlideNoteHead ? "head" : "intermediate") &&
    request.absolutePosition === source.absolutePos &&
    (request.noteType === 8 || request.noteType === slideFlickJudgeNoteType(slideGestureAfterType(source))) &&
    request.multipleDirectionalFlickNoteCount === 0;
  if (request.phase === "head") {
    if (
      validateAutoLiveActivationGraph(source).status !== "ok" ||
      request.absolutePosition !== source.absolutePos ||
      (request.noteType === 10
        ? expectedMultipleDirectionalCount === null ||
          !Number.isInteger(expectedMultipleDirectionalCount) ||
          expectedMultipleDirectionalCount < 1 ||
          request.multipleDirectionalFlickNoteCount !== expectedMultipleDirectionalCount
        : request.multipleDirectionalFlickNoteCount !== 0)
    ) {
      return false;
    }
    switch (source.fireNoteType) {
      case FrontNoteType.Normal:
        return request.noteType === 0;
      case FrontNoteType.Long:
        return request.noteType === 4;
      case FrontNoteType.SlideA:
      case FrontNoteType.SlideB:
        return request.noteType === 8;
      case FrontNoteType.Flick:
        return request.noteType === 3;
      case FrontNoteType.DirectionalFlick:
        return request.noteType === 9 && isDirectionalGameNoteType(source.gameNoteType);
      case FrontNoteType.MultipleDirectionalFlick:
        return request.noteType === 10 && isDirectionalGameNoteType(source.gameNoteType);
      default:
        return false;
    }
  }

  if (
    request.phase === "intermediate" &&
    request.multipleDirectionalFlickNoteCount === 0 &&
    request.noteType === 8 &&
    request.absolutePosition === source.absolutePos &&
    !source.isSlideNoteHead &&
    source.afterNoteType === AfterNoteType.None &&
    ((source.fireNoteType === FrontNoteType.SlideA &&
      source.gameNoteType === GameNoteType.SlideA) ||
      (source.fireNoteType === FrontNoteType.SlideB &&
        source.gameNoteType === GameNoteType.SlideB))
  ) {
    return true;
  }

  if (request.phase !== "tail") {
    return false;
  }
  if (
    source.fireNoteType === FrontNoteType.Long &&
    validateAutoLiveActivationGraph(source).status === "ok" &&
    request.absolutePosition === source.afterNoteAbsolutePos
  ) {
    if (request.noteType === 7
      ? expectedMultipleDirectionalCount === null || expectedMultipleDirectionalCount < 2 ||
        request.multipleDirectionalFlickNoteCount !== expectedMultipleDirectionalCount
      : request.multipleDirectionalFlickNoteCount !== 0) return false;
    switch (source.afterNoteType) {
      case AfterNoteType.Normal:
        return request.noteType === 2;
      case AfterNoteType.Flick:
        return request.noteType === 5;
      case AfterNoteType.DirectionalFlickLeft:
      case AfterNoteType.DirectionalFlickRight:
        return request.noteType === 6;
      case AfterNoteType.MultipleDirectionalFlickLeft:
      case AfterNoteType.MultipleDirectionalFlickRight:
        return request.noteType === 7;
      default:
        return false;
    }
  }
  if (
    request.multipleDirectionalFlickNoteCount !== 0 ||
    request.absolutePosition !== source.absolutePos ||
    source.isSlideNoteHead ||
    source.fireNoteType !== FrontNoteType.None ||
    source.afterNoteType !== AfterNoteType.None
  ) {
    return false;
  }
  switch (source.gameNoteType) {
    case GameNoteType.SlideEndA:
    case GameNoteType.SlideEndB:
      return request.noteType === 8;
    case GameNoteType.SlideEndFlickA:
    case GameNoteType.SlideEndFlickB:
      return request.noteType === 5;
    case GameNoteType.SlideADirectionalFlickLeft:
    case GameNoteType.SlideADirectionalFlickRight:
    case GameNoteType.SlideBDirectionalFlickLeft:
    case GameNoteType.SlideBDirectionalFlickRight:
      return request.noteType === 6;
    case GameNoteType.SlideADirectionalFlickLeftAdd:
    case GameNoteType.SlideADirectionalFlickRightAdd:
    case GameNoteType.SlideBDirectionalFlickLeftAdd:
    case GameNoteType.SlideBDirectionalFlickRightAdd:
      return request.noteType === 7;
    default:
      return false;
  }
}

function isDirectionalGameNoteType(gameNoteType: number): boolean {
  return gameNoteType === GameNoteType.DirectionalFlickLeft ||
    gameNoteType === GameNoteType.DirectionalFlickRight;
}

function cloneBatch(batch: OneFrameJudgementBatch): OneFrameJudgementBatch {
  return {
    ...batch,
    entries: batch.entries.map((entry) => ({
      ...entry,
      buttonTypes: [...entry.buttonTypes],
      spanButtonTypes: [...entry.spanButtonTypes],
    })),
  };
}
