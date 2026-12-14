import { composeAnimationLayer, sampleOrdinaryVisibleClip } from "../../backends/ordinaryVisibleAnimation";
import type { OrdinaryVisibleCurve } from "../../backends/resources/currentOrdinaryVisibleProfile";
import type { OneFrameJudgementEntry } from "../data/oneFrameData";
import type { InGameRecordSnapshot } from "../managers/inGameRecord";

// Local poses for the five supplied sprites. Time in the pose sheets is in 60 Hz frames.
// Compile the authored stops once to the same cubic coefficients as other visible clips.
const channels = ["height", "width", "stretch", "shadow", "qx", "qy", "qz", "qw"] as const;
type Stops = readonly (readonly [frame: number, value: number])[];
const rest = [0, 1, 1, 0.9, 0, 0, 0, 1];
function clip(frames: number, loop: boolean, stops: Partial<Record<typeof channels[number], Stops>>) {
  const curves = channels.map((channel, index): OrdinaryVisibleCurve => {
    const track = stops[channel];
    if (!track) return { channel, index, storage: "constant", value: rest[index]! };
    return { channel, index, storage: "streamed", keys: track.map(([frame, value], i) => {
      const next = track[i + 1];
      const rate = next ? 60 / (next[0] - frame) : 0;
      const delta = next ? next[1] - value : 0;
      return { time: frame / 60, coefficients: [-2 * delta * rate ** 3, 3 * delta * rate ** 2, 0, value] };
    }) };
  });
  const motion = { durationSeconds: frames / 60, loop, curves };
  return { ...motion, reference: sampleOrdinaryVisibleClip(motion, 0) };
}

const idle = clip(110, true, {
  width: [[0, 1], [55, 1.03], [110, 1]], stretch: [[0, 1], [55, 0.97], [110, 1]],
});
const beat = clip(12, false, {
  width: [[0, 1], [6, 1.03], [12, 1]], stretch: [[0, 1], [6, 0.9], [12, 1]],
});
const sync = clip(20, false, {
  height: [[0, 0], [8, 43], [18, 0], [20, 0]], shadow: [[0, 0.9], [8, 0.72], [18, 0.9]],
});
const flick = clip(35, false, {
  height: [[0, 0], [8, 150], [24, 0], [28, 8], [35, 0]], shadow: [[0, 0.9], [8, 0.6], [24, 0.9]],
  stretch: [[0, 1], [5, 1.2], [12, 1], [24, 0.79], [30, 1.04], [35, 1]],
  width: [[0, 1], [5, 0.92], [12, 1], [24, 1.12], [35, 1]],
});
const holdStart = clip(22, false, {
  height: [[0, 0], [10, 38], [18, 0], [22, 0]], shadow: [[0, 0.9], [10, 0.74], [18, 0.9]],
  stretch: [[0, 1], [4, 0.88], [10, 1.08], [18, 0.92], [22, 1]],
});
const holding = clip(120, true, {
  qz: [[0, 0], [30, 0.08716], [60, 0], [90, -0.08716], [120, 0]],
  stretch: [[0, 1], [30, 0.94], [60, 1], [90, 0.94], [120, 1]],
});
const release = clip(35, false, {
  height: [[0, 0], [14, 88], [29, 0], [35, 0]], shadow: [[0, 0.9], [14, 0.7], [29, 0.9]],
  qz: [[0, 0], [10, -0.11], [21, 0.09], [29, 0]],
  stretch: [[0, 1], [5, 0.88], [12, 1.07], [29, 0.88], [35, 1]],
});
const slide = clip(16, false, {
  width: [[0, 1], [8, -1], [16, 1]],
});
const appealJump = clip(35, false, {
  height: [[0, -0.151516], [10, -0.151516], [14, 29.468], [22, 64], [31, 29.097], [35, 0]],
  stretch: [[0, 1], [10, 0.7], [16, 1.1], [22, 1], [32, 0.9], [35, 1]],
  shadow: [[0, 1], [10, 1], [22, 0.75], [35, 1]],
  qy: [[0, 0], [10, 0], [22, Math.SQRT1_2], [35, 0]],
  qw: [[0, 1], [10, 1], [22, Math.SQRT1_2], [35, 1]],
});
const wave = clip(60, true, {
  qz: [[0, 0], [15, 0.06975648], [30, 0], [45, -0.06975648], [60, 0]],
  qw: [[0, 1], [15, 0.99756408], [30, 1], [45, 0.99756408], [60, 1]],
});
const pinch = clip(90, true, {
  qz: [[0, 0], [45, -0.04361939], [90, 0]], qw: [[0, 1], [45, 0.99904823], [90, 1]],
  stretch: [[0, 1], [13, 0.95975], [26, 1], [39, 0.95], [52, 1], [72, 0.96], [90, 1]],
});

export class StageCharacterMotion {
  readonly pose = new Float64Array(rest);
  private base = idle;
  private time = 0;
  private reacting = false;

  private play(motion: typeof idle) {
    this.base = motion;
    this.time = 0;
    this.reacting = motion !== beat && motion !== idle;
  }

  judge(entry: OneFrameJudgementEntry) {
    if (entry.noteType === 1) { this.reacting = false; return; }
    if (entry.adjustedResult === 0) return;
    switch (entry.noteType) {
      case 0: if (entry.isSync) this.play(sync); break;
      case 2: this.play(release); break;
      case 4: this.play(holdStart); break;
      case 8: this.play(slide); break;
      case 3: case 5: case 6: case 7: case 9: case 10: this.play(flick); break;
    }
  }

  reset() {
    if (this.base !== idle) this.play(idle);
  }

  advance(delta: number, pulse: boolean) {
    this.time += delta;
    if (this.reacting && !this.base.loop && this.time >= this.base.durationSeconds) {
      if (this.base === holdStart) {
        const remainder = this.time - holdStart.durationSeconds;
        this.play(holding);
        this.time = remainder;
      } else this.reacting = false;
    }
    if (pulse && !this.reacting) this.play(beat);
  }

  sample(condition: StageCharacterCondition) {
    composeAnimationLayer(this.pose, sampleOrdinaryVisibleClip(this.base, this.time), 1);
    if (condition.sample) composeAnimationLayer(this.pose, condition.sample, 0.5, condition.reference);
    return this.pose;
  }
}

// The single-player band shares one condition layer, independent of individual note reactions.
export class StageCharacterCondition {
  private motion: typeof idle | null = null;
  private elapsed = 0;
  private speed = 1;
  private good = false;
  private beatRemaining = 0;
  sample: readonly number[] | null = null;
  get reference() { return this.motion?.reference; }
  get face(): "normal" | "happy" | "pinch" {
    if (this.motion === pinch) return "pinch";
    return this.motion === wave || (this.motion === appealJump && this.elapsed >= 22 / 60) ? "happy" : "normal";
  }

  constructor(private readonly targetCombo: number) {}

  private play(motion: typeof idle | null) {
    this.motion = motion;
    this.elapsed = 0;
    this.sample = motion?.reference ?? null;
  }

  reflect(record: InGameRecordSnapshot) {
    const life = record.currentLife / record.playerMaxLife;
    const reached = record.currentCombo >= this.targetCombo;
    if (reached && !this.good && Math.trunc(life * 100) >= 1) this.play(appealJump);
    this.good = reached;
    if (reached && (this.motion === appealJump || this.motion === wave)) return;
    const next = life <= 0.25 ? pinch : null;
    if (next !== this.motion) this.play(next);
  }

  advance(delta: number, bpm: number): boolean {
    this.beatRemaining -= delta;
    const pulse = this.beatRemaining <= 0;
    if (pulse) this.beatRemaining = 120 / bpm;
    if (this.motion) {
      this.elapsed += delta * (this.motion === wave ? this.speed : 1);
      if (this.motion === appealJump && this.elapsed >= appealJump.durationSeconds) {
        this.speed = bpm / 240;
        this.elapsed = (this.elapsed - appealJump.durationSeconds) * this.speed;
        this.motion = wave;
      }
      this.sample = sampleOrdinaryVisibleClip(this.motion, this.elapsed);
    }
    return pulse;
  }

  reset() {
    this.good = false;
    this.play(null);
  }
}
