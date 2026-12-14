import { Container, Matrix, Sprite, type Texture } from "pixi.js";
import type { PreparedSessionPresentation } from "../../assembly/sessionPresentationDerivation";
import type { OneFrameJudgementBatch } from "../../engine/data/oneFrameData";
import type { InGameRecordSnapshot } from "../../engine/managers/inGameRecord";
import { StageCharacterCondition, StageCharacterMotion } from "../../engine/rendering/stageCharacterAnimation";
import { linearTintFromSrgbChannels } from "./hud/nguiMaterialPipeline";

export type StageMember = PreparedSessionPresentation["sdCharacters"][number] & {
  readonly normal: Texture;
  readonly happy: Texture;
  readonly pinch: Texture;
};

const targetCombo = { EASY: 10, NORMAL: 30, HARD: 50, EXPERT: 100, SPECIAL: 100 };

/** SDCharaUI lives in the same TRSRoot coordinates as the speakers. */
export class PixiStageCharacters {
  readonly root = new Container({ label: "SDCharaUI", sortableChildren: true });
  private readonly members;
  private readonly condition: StageCharacterCondition;
  private readonly matrix = new Matrix();

  constructor(members: readonly StageMember[], shadowTexture: Texture, difficulty: keyof typeof targetCombo) {
    this.condition = new StageCharacterCondition(targetCombo[difficulty]);
    this.members = members.map((member, index) => {
      const shadow = new Sprite({ label: `StageShadow${index}`, texture: shadowTexture, anchor: 0.5 });
      shadow.position.set(member.x, -member.y - 4 * member.scale);
      shadow.zIndex = 4;
      const body = new Sprite({ label: `StartupSdCharacter${index}`, texture: member.normal });
      // Bottom-centre pivot, local y = -16 on the half-size 400 × 460 sprite.
      body.anchor.set(0.5, 1 - 16 / 230);
      body.zIndex = index % 2 === 0 ? 6 : 5;
      this.root.addChild(shadow, body);
      return { member, body, shadow, motion: new StageCharacterMotion() };
    });
    this.publish();
  }

  setBrightness(progress: number) {
    for (const { member, body } of this.members) {
      const value = (0.12 + (0.9 - 0.12) * progress) * member.brightness;
      body.tint = linearTintFromSrgbChannels(value, value, value);
    }
  }

  advance(delta: number, bpm: number | null) {
    const pulse = bpm !== null && this.condition.advance(delta, bpm);
    for (const { motion } of this.members) motion.advance(delta, pulse);
    this.publish();
  }

  reflect(batch: OneFrameJudgementBatch, record?: InGameRecordSnapshot) {
    for (const entry of batch.entries) {
      for (const button of entry.buttonTypes) {
        if (button >= 1 && button <= 5) this.members[button - 1]!.motion.judge(entry);
      }
    }
    if (record) this.condition.reflect(record);
    this.publish();
  }

  reset() {
    this.condition.reset();
    for (const { motion } of this.members) motion.reset();
    this.publish();
  }

  private publish() {
    for (const { member, motion, body, shadow } of this.members) {
      const pose = motion.sample(this.condition);
      body.texture = member[this.condition.face];
      const sx = pose[1]! * member.scale * 0.5, sy = pose[2]! * member.scale * 0.5;
      const x = pose[4]!, y = pose[5]!, z = pose[6]!, w = pose[7]!;
      // Orthographic XY projection of the local quaternion with the stage Y axis flipped.
      this.matrix.set((1 - 2 * (y * y + z * z)) * sx, -2 * (x * y + w * z) * sx,
        -2 * (x * y - w * z) * sy, (1 - 2 * (x * x + z * z)) * sy,
        member.x, -member.y - member.scale * pose[0]!);
      body.setFromMatrix(this.matrix);
      const size = member.scale * pose[3]!;
      shadow.scale.set(212 * size / shadow.texture.width, 50 * size / shadow.texture.height);
    }
  }
}
