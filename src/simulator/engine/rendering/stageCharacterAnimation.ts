import { characterMotions, type CharacterAction } from "../data/stageCommand";
import data from "../../../data/simulator/stageCharacters.json";
import { composeAnimationLayer, sampleOrdinaryVisibleClip } from "../../backends/ordinaryVisibleAnimation";
import type { OrdinaryVisibleClip } from "../../backends/resources/currentOrdinaryVisibleProfile";
import type { OneFrameJudgementEntry } from "../data/oneFrameData";
import type { InGameRecordSnapshot } from "../managers/inGameRecord";

type CharacterClip = Pick<OrdinaryVisibleClip, "durationSeconds" | "loop" | "curves"> & {
  readonly bindings: readonly {
    path: "body" | "shadow" | "";
    property: "position" | "rotation" | "scale" | "euler";
    index: number;
  }[];
  readonly events: readonly { time: number; functionName: string; data: string }[];
};

const clips = data.clips as unknown as Record<keyof typeof data.clips, CharacterClip>;

// Transform channels are local to SDCharaUI. The final four components are xyzw.
const { body: restBody, shadow: restShadow } = data;
export const bodySpriteTransform = data.bodySprite;

class Pose {
  readonly body = new Float64Array(restBody);
  readonly shadow = new Float64Array(restShadow);

  sample(clip: CharacterClip, time: number) {
    const values = sampleOrdinaryVisibleClip(clip, time);
    this.body.set(restBody);
    this.shadow.set(restShadow);
    for (const { path, property, index } of clip.bindings) {
      // The only root and Euler bindings in this controller are constant zero.
      // Keep the slot position and the prefab's identity rotation for those curves.
      if (path === "" || property === "euler") continue;
      const target = this[path];
      const offset = property === "position" ? 0 : property === "scale" ? 3 : 6;
      for (let i = 0; i < (property === "rotation" ? 4 : 3); i++) target[offset + i] = values[index + i]!;
    }
    return this;
  }
}

// Each nonempty Appeal clip uses its own first sample as its additive reference.
const references = new Map([clips.chara_appealJump, clips.chara_appealWave, clips.chara_pinch]
  .map(clip => [clip, new Pose().sample(clip, 0)]));

export class StageCharacterMotion {
  private readonly base = new Pose();
  private readonly pose = new Pose();
  private motion = clips.chara_idle;
  private time = 0;
  private reacting = false;

  private play(motion: CharacterClip, time = 0) {
    this.motion = motion;
    this.time = time;
  }

  command(action: CharacterAction): boolean {
    if (this.reacting) return false;
    this.play(clips[characterMotions[action]]);
    return true;
  }

  private react(motion: CharacterClip) {
    this.reacting = true;
    this.play(motion);
  }

  judge(entry: OneFrameJudgementEntry) {
    if (entry.noteType === 1) { this.reacting = false; return; }
    if (entry.adjustedResult === 0) return;
    switch (entry.noteType) {
      case 0: if (entry.isSync) this.react(clips.chara_noteSyncJump); break;
      case 2: this.react(clips.chara_longnote_after); break;
      case 4: this.react(clips.chara_longNoteStart); break;
      case 8: this.react(clips.chara_note_spin); break;
      case 3: case 5: case 6: case 7: case 9: case 10: this.react(clips.chara_flickNote); break;
    }
  }

  reset() {
    this.reacting = false;
    if (this.motion !== clips.chara_idle) this.play(clips.chara_idle);
  }

  advance(delta: number, pulse: boolean) {
    const previous = Math.fround(this.time);
    this.time += delta;
    if (this.reacting) for (const event of this.motion.events) {
      if (event.time <= previous || event.time > Math.fround(this.time)) continue;
      if (event.functionName === "PlayEffectTouchingLongNote") {
        this.play(clips.chara_longNoteTouching, Math.fround(this.time) - event.time);
        break;
      }
      if (event.functionName === "OnNoteEffectAnimEnd") this.reacting = false;
    }
    if (pulse) this.command("zun");
  }

  sample(condition: StageCharacterCondition) {
    const base = this.base.sample(this.motion, this.time);
    composeAnimationLayer(this.pose.body, base.body, 1);
    composeAnimationLayer(this.pose.shadow, base.shadow, 1);
    const reference = condition.reference;
    if (reference) {
      composeAnimationLayer(this.pose.body, condition.pose.body, 0.5, reference.body);
      composeAnimationLayer(this.pose.shadow, condition.pose.shadow, 0.5, reference.shadow);
    }
    return this.pose;
  }
}

// The single-player band shares one condition layer, independent of individual note reactions.
export class StageCharacterCondition {
  readonly pose = new Pose();
  private motion = clips.noneAnim;
  private elapsed = 0;
  private speed = 1;
  private good = false;
  private beatRemaining = 0;
  face: "normal" | "happy" | "pinch" = "normal";
  get reference() { return references.get(this.motion); }

  constructor(private readonly targetCombo: number) {}

  private play(motion: CharacterClip) {
    this.motion = motion;
    this.elapsed = 0;
    this.face = "normal";
    if (motion !== clips.noneAnim) this.pose.sample(motion, 0);
    for (const event of motion.events) {
      if (event.time === 0 && event.functionName === "OnChangeSDSprite" && event.data === "anim004") this.face = "pinch";
    }
  }

  reflect(record: InGameRecordSnapshot) {
    const life = record.currentLife / record.playerMaxLife;
    const reached = record.currentCombo >= this.targetCombo;
    if (reached && !this.good && Math.trunc(life * 100) >= 1) this.play(clips.chara_appealJump);
    this.good = reached;
    if (reached) return;
    const next = life <= 0.25 ? clips.chara_pinch : clips.noneAnim;
    if (next !== this.motion) this.play(next);
  }

  advance(delta: number, bpm: number, pulseEnabled: boolean): boolean {
    // The Animator uses Normal time. Only the two-beat countdown stops during manual pause.
    if (pulseEnabled) this.beatRemaining -= delta;
    const pulse = pulseEnabled && this.beatRemaining <= 0;
    if (pulse) this.beatRemaining = 120 / bpm;
    if (this.motion === clips.noneAnim) return pulse;
    const previous = Math.fround(this.elapsed);
    this.elapsed += delta * (this.motion === clips.chara_appealWave ? this.speed : 1);
    for (const event of this.motion.events) {
      if (event.time <= previous || event.time > Math.fround(this.elapsed)) continue;
      if (event.functionName === "OnSpriteChangeJumpAppeal") this.face = "happy";
      if (event.functionName === "OnFinishJumpAppeal") {
        this.speed = bpm / 240;
        this.elapsed = (Math.fround(this.elapsed) - event.time) * this.speed;
        this.motion = clips.chara_appealWave;
        break;
      }
    }
    this.pose.sample(this.motion, this.elapsed);
    return pulse;
  }

  reset() {
    // MoveTime clears the visible layer, not the previous combo threshold.
    this.play(clips.noneAnim);
  }
}
