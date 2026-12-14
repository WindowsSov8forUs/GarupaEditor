import type { CharacterAction } from "../../engine/data/stageCommand";
import { Container, Matrix, Sprite, type Texture } from "pixi.js";
import type { PreparedSessionPresentation } from "../../assembly/sessionPresentationDerivation";
import type { OneFrameJudgementBatch } from "../../engine/data/oneFrameData";
import type { InGameRecordSnapshot } from "../../engine/managers/inGameRecord";
import { bodySpriteTransform, StageCharacterCondition, StageCharacterMotion } from "../../engine/rendering/stageCharacterAnimation";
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
      shadow.zIndex = 4;
      const body = new Sprite({ label: `StartupSdCharacter${index}`, texture: member.normal });
      // Fold the static body/bodySprite child into the bottom-centred sprite's anchor.
      body.anchor.set(0.5, 1 + bodySpriteTransform[1]! / (member.normal.height * bodySpriteTransform[4]!));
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

  command(index: number, action: CharacterAction) {
    const member = this.members[index];
    if (member?.motion.command(action)) this.publishMember(member);
  }

  advance(delta: number, bpm: number, pulseEnabled: boolean) {
    const pulse = this.condition.advance(delta, bpm, pulseEnabled);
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
    for (const member of this.members) this.publishMember(member);
  }

  private publishMember({ member, motion, body, shadow }: typeof this.members[number]) {
    const pose = motion.sample(this.condition);
    body.texture = member[this.condition.face];
    this.applyTransform(body, member, pose.body, bodySpriteTransform[3]!, bodySpriteTransform[4]!);
    this.applyTransform(shadow, member, pose.shadow, 212 / shadow.texture.width, 50 / shadow.texture.height);
  }

  private applyTransform(sprite: Sprite, member: StageMember, trs: Float64Array, scaleX: number, scaleY: number) {
    const sx = trs[3]! * member.scale * scaleX, sy = trs[4]! * member.scale * scaleY;
    const x = trs[6]!, y = trs[7]!, z = trs[8]!, w = trs[9]!;
    // Orthographic XY projection of the local quaternion with the stage Y axis flipped.
    this.matrix.set((1 - 2 * (y * y + z * z)) * sx, -2 * (x * y + w * z) * sx,
      -2 * (x * y - w * z) * sy, (1 - 2 * (x * x + z * z)) * sy,
      member.x + member.scale * trs[0]!, -member.y - member.scale * trs[1]!);
    sprite.setFromMatrix(this.matrix);
  }
}
