import { useEffect, useMemo, useRef, useState } from "react";
import {
  CARD_ATTRIBUTE_LABELS,
  OFFICIAL_BAND_METAS,
  OFFICIAL_CHARACTER_NAMES,
  cardContentFontFamily,
  formatCardDisplayName,
} from "../../cards/cardDisplayMeta";
import { convertImageFileToRgbaPng, detectSupportedAudioMime } from "../../cards/cardImagePrep";
import type { SaveCustomCardResult, StoredCustomCard } from "../../cards/cardLibrary";
import { formatCustomCardError } from "../../cards/errors";
import type { ResourceConsumerLease } from "../../resources/contracts";
import {
  CARD_FORMAT,
  CARD_SCHEMA_VERSION,
  canonicalCardFileName,
  generateCardId,
  validateCustomCardManifest,
  type CardAttribute,
  type CardRarity,
  type CardVariant,
  type CustomCardManifest,
  type MediaRef,
  type OnceEffect,
  type ScoreCondition,
  type TimedEffect,
} from "../../cards/manifest";
import { standardCardStatsForRarity } from "../../cards/officialStats";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { customCardResourceRef } from "../../resources/displayImage";
import { observeResourceIntegrity } from "../../resources/sha256";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalFormInput, OriginalStepStepper } from "../OriginalFormParts";
import { OriginalScrollPopupList, type OriginalScrollPopupOption } from "../OriginalScrollPopupList";
import { OriginalTabSwitch } from "../OriginalTabSwitch";
import { OriginalButton } from "../OriginalUi";
import { ORIGINAL_PORTRAIT_HEIGHT, PORTRAIT_LEFT } from "../originalPortraitLayout";
import { StandardModal } from "../StandardModal";
import { CardCropModal } from "./CardCropModal";
import { CardThumbnail } from "./CardThumbnail";
import "./cards.css";

interface VariantDraft {
  fullArt?: MediaRef;
  squareThumb?: MediaRef;
  standingTrim?: MediaRef;
  portraitOffsetX: number;
  portraitOffsetY: number;
  portraitScale: number;
  cutInX: number;
  cutInY: number;
  cutInScale: number;
}

export interface CardEditorModalProps {
  readonly open: boolean;
  readonly editingCard: StoredCustomCard | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly saveCard: (manifest: CustomCardManifest, media: Readonly<Record<string, Uint8Array>>) => Promise<SaveCustomCardResult>;
}

const VARIANT_TABS: readonly { key: CardVariant; label: string }[] = [
  { key: "normal", label: "特训前" },
  { key: "after_training", label: "特训后" },
];
const CHIBI_TABS: readonly { key: "default" | "official"; label: string }[] = [
  { key: "default", label: "默认小人" },
  { key: "official", label: "官方服装" },
];
const RARITY_OPTIONS: readonly OriginalScrollPopupOption[] = [1, 2, 3, 4, 5].map((r) => ({ key: String(r), label: `★${r}` }));
const ATTR_OPTIONS: readonly OriginalScrollPopupOption[] = (["powerful", "cool", "pure", "happy"] as const).map((a) => ({ key: a, label: CARD_ATTRIBUTE_LABELS[a] }));
const CHAR_KIND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "official", label: "官方角色" },
  { key: "custom", label: "自定义角色" },
];
const BAND_KIND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "official", label: "官方乐队" },
  { key: "custom", label: "自定义乐队" },
];
const CHAR_OPTIONS: readonly OriginalScrollPopupOption[] = Object.entries(OFFICIAL_CHARACTER_NAMES).map(([id, name]) => ({ key: id, label: name }));
const BAND_OPTIONS: readonly OriginalScrollPopupOption[] = OFFICIAL_BAND_METAS.map((b) => ({ key: String(b.bandId), label: b.name }));
const ONCE_COND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "always", label: "始终生效" },
  { key: "life_at_least", label: "生命值不低于" },
  { key: "life_below", label: "生命值低于" },
];
const TIMED_KIND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "score_up", label: "得分提升" },
  { key: "judgment_upgrade", label: "判定强化" },
  { key: "damage_shield", label: "生命减少无效" },
  { key: "never_die", label: "生命值 0 回避" },
];
const SCORE_COND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "always", label: "始终生效" },
  { key: "perfect_only", label: "仅限 PERFECT" },
  { key: "until_great_or_below", label: "到 GREAT 以下出现为止" },
  { key: "life_at_least", label: "生命值不低于" },
  { key: "life_below", label: "生命值低于" },
];
const JUDGE_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "great", label: "GREAT 以上" },
  { key: "good", label: "GOOD 以上" },
  { key: "bad", label: "BAD 以上" },
];
const GREAT_BELOW_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "无衰减" },
  { key: "half", label: "GREAT 以下减半" },
  { key: "zero", label: "GREAT 以下归零" },
];
const UNIFICATION_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "无统一加成" },
  { key: "same_band", label: "同乐队加成" },
  { key: "same_attribute", label: "同属性加成" },
];

class CardEditorValidationError extends Error {}

/** Text-backed OriginalStepStepper that accepts intermediate strings like "-", "0.", "-18", "1.05". */
function StepNumberField({
  label,
  value,
  step = 1,
  min,
  max,
  integer = false,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly onChange: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const lastCommittedRef = useRef(value);
  useEffect(() => {
    if (value !== lastCommittedRef.current) {
      lastCommittedRef.current = value;
      setText(String(value));
    }
  }, [value]);

  const clamp = (num: number) => {
    let out = integer ? Math.round(num) : Number(num.toFixed(4));
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
  };
  const pattern = integer ? /^-?\d*$/ : /^-?\d*\.?\d*$/;

  return (
    <OriginalStepStepper
      label={label}
      text={text}
      canDecrease={min === undefined || value > min}
      canIncrease={max === undefined || value < max}
      onDecrease={() => {
        const next = clamp(value - step);
        lastCommittedRef.current = next;
        setText(String(next));
        onChange(next);
      }}
      onIncrease={() => {
        const next = clamp(value + step);
        lastCommittedRef.current = next;
        setText(String(next));
        onChange(next);
      }}
      editable={{
        value: text,
        onChange: (raw) => {
          if (!pattern.test(raw)) return;
          setText(raw);
          if (raw === "" || raw === "-" || raw === "." || raw === "-.") return;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return;
          // Only commit when strictly within bounds so typing "0.5" never clamps "0" to min mid-keystroke.
          if ((min !== undefined && parsed < min) || (max !== undefined && parsed > max)) return;
          const normalized = integer ? Math.round(parsed) : Number(parsed.toFixed(4));
          lastCommittedRef.current = normalized;
          onChange(normalized);
        },
        onBlur: () => {
          if (text === "" || text === "-" || text === "." || text === "-.") {
            lastCommittedRef.current = value;
            setText(String(value));
            return;
          }
          const parsed = Number(text);
          if (!Number.isFinite(parsed)) {
            lastCommittedRef.current = value;
            setText(String(value));
            return;
          }
          const clamped = clamp(parsed);
          lastCommittedRef.current = clamped;
          setText(String(clamped));
          if (clamped !== value) onChange(clamped);
        },
      }}
    />
  );
}

function makeEmptyVariantDraft(): VariantDraft {
  return { portraitOffsetX: 0, portraitOffsetY: 0, portraitScale: 1, cutInX: 0, cutInY: 0, cutInScale: 1 };
}

function variantHasAnyImage(draft: VariantDraft): boolean {
  return Boolean(draft.fullArt || draft.squareThumb || draft.standingTrim);
}

function variantDraftFromManifest(v: NonNullable<CustomCardManifest["variants"]["normal"]>): VariantDraft {
  return {
    fullArt: v.fullArt,
    squareThumb: v.squareThumb,
    standingTrim: v.standingTrim,
    portraitOffsetX: v.placement?.portraitOffsetX ?? 0,
    portraitOffsetY: v.placement?.portraitOffsetY ?? 0,
    portraitScale: v.placement?.portraitScale ?? 1,
    cutInX: v.placement?.cutInX ?? 0,
    cutInY: v.placement?.cutInY ?? 0,
    cutInScale: v.placement?.cutInScale ?? 1,
  };
}

export function CardEditorModal({
  open,
  editingCard,
  onClose,
  onSaved,
  saveCard,
}: CardEditorModalProps) {
  const manager = useApplicationResourceManager();
  const isEdit = editingCard !== null;

  const [cardId, setCardId] = useState("");
  const [title, setTitle] = useState("");
  const [charKind, setCharKind] = useState<"official" | "custom">("official");
  const [charId, setCharId] = useState(1);
  const [charCustomName, setCharCustomName] = useState("");
  const [bandKind, setBandKind] = useState<"official" | "custom">("official");
  const [bandId, setBandId] = useState(1);
  const [bandCustomName, setBandCustomName] = useState("");
  const [bandEmblem, setBandEmblem] = useState<MediaRef | undefined>(undefined);
  const [rarity, setRarity] = useState<CardRarity>(4);
  const [attribute, setAttribute] = useState<CardAttribute>("happy");

  const [editVariant, setEditVariant] = useState<CardVariant>("normal");
  const [activeVariant, setActiveVariant] = useState<CardVariant>("normal");
  const [variants, setVariants] = useState<Partial<Record<CardVariant, VariantDraft>>>({});

  const [performance, setPerformance] = useState(11360);
  const [technique, setTechnique] = useState(11360);
  const [visual, setVisual] = useState(11360);

  const [skillEnabled, setSkillEnabled] = useState(true);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillDuration, setSkillDuration] = useState(7);
  const [onceEffects, setOnceEffects] = useState<OnceEffect[]>([]);
  const [timedEffects, setTimedEffects] = useState<TimedEffect[]>([
    { kind: "score_up", boostPct: 110, condition: { kind: "always" } },
  ]);

  const [chibiKind, setChibiKind] = useState<"default" | "official">("default");
  const [chibiCode, setChibiCode] = useState("");
  const [cutInText, setCutInText] = useState("");
  const [cutInVoice, setCutInVoice] = useState<MediaRef | undefined>(undefined);

  const [newMedia, setNewMedia] = useState<Record<string, Uint8Array>>({});
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const createdUrlsRef = useRef<string[]>([]);

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [cropRequest, setCropRequest] = useState<{ file: Blob; variant: CardVariant } | null>(null);
  const [playingVoice, setPlayingVoice] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stagePreviewRef = useRef<HTMLDivElement | null>(null);
  const emblemInputRef = useRef<HTMLInputElement>(null);
  const fullArtInputRef = useRef<HTMLInputElement>(null);
  const thumbInputRef = useRef<HTMLInputElement>(null);
  const trimInputRef = useRef<HTMLInputElement>(null);
  const voiceInputRef = useRef<HTMLInputElement>(null);
  const [stagePreviewHeight, setStagePreviewHeight] = useState(160);

  const releaseCreatedUrls = () => {
    for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
    createdUrlsRef.current = [];
  };

  useEffect(() => {
    if (!open) return;
    releaseCreatedUrls();
    setNewMedia({});
    setPreviewUrls({});
    setError(null);
    setDirty(false);
    setConfirmLeaveOpen(false);
    setCropRequest(null);

    if (editingCard) {
      const m = editingCard.manifest;
      setCardId(m.cardId);
      setTitle(m.title);
      if (m.character.kind === "official") { setCharKind("official"); setCharId(m.character.characterId); setCharCustomName(""); }
      else { setCharKind("custom"); setCharCustomName(m.character.name); }
      if (m.band.kind === "official") { setBandKind("official"); setBandId(m.band.bandId); setBandCustomName(""); setBandEmblem(undefined); }
      else { setBandKind("custom"); setBandCustomName(m.band.name); setBandEmblem(m.band.emblem); }
      setRarity(m.rarity);
      setAttribute(m.attribute);
      setActiveVariant(m.activeVariant);
      setEditVariant(m.activeVariant);
      const vDrafts: Partial<Record<CardVariant, VariantDraft>> = {};
      if (m.variants.normal) vDrafts.normal = variantDraftFromManifest(m.variants.normal);
      if (m.variants.after_training) vDrafts.after_training = variantDraftFromManifest(m.variants.after_training);
      setVariants(vDrafts);
      setPerformance(m.stats.performance);
      setTechnique(m.stats.technique);
      setVisual(m.stats.visual);
      if (m.skill) {
        setSkillEnabled(true);
        setSkillName(m.skill.name);
        setSkillDesc(m.skill.description);
        setSkillDuration(m.skill.durationSec);
        setOnceEffects(structuredClone(m.skill.onceEffects ? [...m.skill.onceEffects] : []));
        setTimedEffects(structuredClone([...m.skill.timedEffects]));
      } else {
        setSkillEnabled(false);
        setSkillName("");
        setSkillDesc("");
        setSkillDuration(7);
        setOnceEffects([]);
        setTimedEffects([]);
      }
      if (m.stageChibi) { setChibiKind("official"); setChibiCode(m.stageChibi.assetCode); }
      else { setChibiKind("default"); setChibiCode(""); }
      setCutInText(m.cutIn?.text ?? "");
      setCutInVoice(m.cutIn?.voice);

      let cancelled = false;
      let activeLease: ResourceConsumerLease | null = null;
      void (async () => {
        const snapshot = await manager.createSnapshotFromRefs({ card: customCardResourceRef(m.cardId) });
        if (snapshot.status === "rejected" || cancelled) return;
        const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
        if (acquired.status === "rejected") return;
        if (cancelled) {
          await acquired.value.release();
          return;
        }
        // Keep the lease alive for the whole edit session so opened blob URLs stay readable until close.
        activeLease = acquired.value;
        const urls: Record<string, string> = {};
        for (const file of acquired.value.listFiles("card")) {
          if (!file.logicalPath.startsWith("media/")) continue;
          const hash = file.logicalPath.slice("media/".length);
          const url = await acquired.value.openObjectUrl("card", file.logicalPath);
          if (cancelled) return;
          urls[hash] = url;
        }
        if (!cancelled) setPreviewUrls((prev) => ({ ...prev, ...urls }));
      })();
      return () => {
        cancelled = true;
        if (activeLease) {
          void activeLease.release();
          activeLease = null;
        }
        releaseCreatedUrls();
        audioRef.current?.pause();
        setPlayingVoice(false);
      };
    }

    const std = standardCardStatsForRarity(4);
    setCardId(generateCardId());
    setTitle("");
    setCharKind("official"); setCharId(1); setCharCustomName("");
    setBandKind("official"); setBandId(1); setBandCustomName(""); setBandEmblem(undefined);
    setRarity(4); setAttribute("happy");
    setEditVariant("normal"); setActiveVariant("normal");
    setVariants({});
    setPerformance(std.performance); setTechnique(std.technique); setVisual(std.visual);
    setSkillEnabled(true); setSkillName(""); setSkillDesc(""); setSkillDuration(7);
    setOnceEffects([]);
    setTimedEffects([{ kind: "score_up", boostPct: 110, condition: { kind: "always" } }]);
    setChibiKind("default"); setChibiCode(""); setCutInText(""); setCutInVoice(undefined);
    return () => {
      releaseCreatedUrls();
      audioRef.current?.pause();
      setPlayingVoice(false);
    };
  }, [open, editingCard, manager]);

  useEffect(() => {
    if (!open) return;
    const node = stagePreviewRef.current;
    if (!node) return;
    const update = () => {
      const h = node.clientHeight;
      if (h > 0) setStagePreviewHeight(h);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(node);
    return () => ro.disconnect();
  }, [open]);

  const markDirty = () => setDirty(true);
  const currentDraft = variants[editVariant] ?? makeEmptyVariantDraft();

  // Functional update so concurrent async uploads or stepper edits never overwrite each other.
  const patchVariant = (variant: CardVariant, patch: Partial<VariantDraft>) => {
    setVariants((prev) => ({
      ...prev,
      [variant]: { ...(prev[variant] ?? makeEmptyVariantDraft()), ...patch },
    }));
  };

  const registerBlob = async (bytes: Uint8Array, mimeType: string, fileName: string): Promise<MediaRef> => {
    const observed = await observeResourceIntegrity(bytes);
    if (observed.status === "rejected") throw new Error(observed.failure.boundary);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mimeType }));
    createdUrlsRef.current.push(url);
    setNewMedia((prev) => ({ ...prev, [observed.value.sha256]: bytes }));
    setPreviewUrls((prev) => ({ ...prev, [observed.value.sha256]: url }));
    return {
      sha256: observed.value.sha256,
      byteLength: observed.value.byteLength,
      mimeType,
      fileName,
    };
  };

  const handleCropApplied = async (result: { fullArtBytes: Uint8Array; squareThumbBytes: Uint8Array }) => {
    const targetVariant = cropRequest?.variant ?? editVariant;
    setCropRequest(null);
    setError(null);
    try {
      const [fullRef, thumbRef] = await Promise.all([
        registerBlob(result.fullArtBytes, "image/png", canonicalCardFileName(`variants.${targetVariant}.fullArt`, "image/png")),
        registerBlob(result.squareThumbBytes, "image/png", canonicalCardFileName(`variants.${targetVariant}.squareThumb`, "image/png")),
      ]);
      patchVariant(targetVariant, { fullArt: fullRef, squareThumb: thumbRef });
      markDirty();
    } catch {
      setError("图片处理失败，请重试。");
    }
  };

  const handleUploadThumb = async (file: File | undefined) => {
    if (!file) return;
    const targetVariant = editVariant;
    setError(null);
    try {
      const png = await convertImageFileToRgbaPng(file, "squareThumb", { width: 180, height: 180 });
      const ref = await registerBlob(png, "image/png", canonicalCardFileName(`variants.${targetVariant}.squareThumb`, "image/png"));
      patchVariant(targetVariant, { squareThumb: ref });
      markDirty();
    } catch {
      setError("头像处理失败，请确认图片格式有效后重试。");
    }
  };

  const handleUploadTrim = async (file: File | undefined) => {
    if (!file) return;
    const targetVariant = editVariant;
    setError(null);
    try {
      const png = await convertImageFileToRgbaPng(file, "standingTrim", null);
      const ref = await registerBlob(png, "image/png", canonicalCardFileName(`variants.${targetVariant}.standingTrim`, "image/png"));
      patchVariant(targetVariant, { standingTrim: ref });
      markDirty();
    } catch {
      setError("透明立绘处理失败，请确认图片格式有效后重试。");
    }
  };

  const handleUploadEmblem = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const png = await convertImageFileToRgbaPng(file, "band.emblem", { width: 128, height: 128 });
      const ref = await registerBlob(png, "image/png", canonicalCardFileName("band.emblem", "image/png"));
      setBandEmblem(ref);
      markDirty();
    } catch {
      setError("徽标处理失败，请确认图片格式有效后重试。");
    }
  };

  const handleUploadVoice = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const mime = detectSupportedAudioMime(file.name, file.type);
      if (!mime) {
        setError("切入语音仅支持 OGG、MP3、WAV 或 M4A 格式。");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const ref = await registerBlob(bytes, mime, canonicalCardFileName("cutIn.voice", mime));
      setCutInVoice(ref);
      markDirty();
    } catch {
      setError("语音加载失败，请重试。");
    }
  };

  const toggleVoicePreview = () => {
    if (!cutInVoice) return;
    const url = previewUrls[cutInVoice.sha256];
    if (!url) return;
    if (playingVoice && audioRef.current) {
      audioRef.current.pause();
      setPlayingVoice(false);
      return;
    }
    const audio = new Audio(url);
    audioRef.current = audio;
    audio.onended = () => setPlayingVoice(false);
    setPlayingVoice(true);
    void audio.play().catch(() => setPlayingVoice(false));
  };

  const validateAndBuildManifest = (): CustomCardManifest => {
    if (title.trim().length === 0) throw new CardEditorValidationError("请输入卡牌称号。");
    if (charKind === "custom" && charCustomName.trim().length === 0) throw new CardEditorValidationError("请输入自定义角色名称。");
    if (bandKind === "custom" && bandCustomName.trim().length === 0) throw new CardEditorValidationError("请输入自定义乐队名称。");
    if (chibiKind === "official" && chibiCode.trim().length === 0) throw new CardEditorValidationError("请输入官方服装代号，或切换为默认小人。");
    if (skillEnabled && onceEffects.length === 0 && timedEffects.length === 0) {
      throw new CardEditorValidationError("已启用技能，请至少添加一项瞬时或持续效果，或关闭「启用技能」。");
    }

    const builtVariants: { normal?: CustomCardManifest["variants"]["normal"]; after_training?: CustomCardManifest["variants"]["after_training"] } = {};
    for (const v of ["normal", "after_training"] as const) {
      const d = variants[v];
      // Ignore empty variants created merely by viewing a tab.
      if (!d || !variantHasAnyImage(d)) continue;
      const label = v === "normal" ? "特训前" : "特训后";
      if (!d.fullArt) throw new CardEditorValidationError(`「${label}」缺少整张卡面，请上传或清除此形态。`);
      if (!d.squareThumb) throw new CardEditorValidationError(`「${label}」缺少正方形头像，请上传或清除此形态。`);
      const hasPlacement =
        d.portraitOffsetX !== 0 || d.portraitOffsetY !== 0 || d.portraitScale !== 1
        || d.cutInX !== 0 || d.cutInY !== 0 || d.cutInScale !== 1;
      builtVariants[v] = {
        fullArt: d.fullArt,
        squareThumb: d.squareThumb,
        ...(d.standingTrim ? { standingTrim: d.standingTrim } : {}),
        ...(hasPlacement
          ? {
              placement: {
                ...(d.portraitOffsetX !== 0 ? { portraitOffsetX: d.portraitOffsetX } : {}),
                ...(d.portraitOffsetY !== 0 ? { portraitOffsetY: d.portraitOffsetY } : {}),
                ...(d.portraitScale !== 1 ? { portraitScale: d.portraitScale } : {}),
                ...(d.cutInX !== 0 ? { cutInX: d.cutInX } : {}),
                ...(d.cutInY !== 0 ? { cutInY: d.cutInY } : {}),
                ...(d.cutInScale !== 1 ? { cutInScale: d.cutInScale } : {}),
              },
            }
          : {}),
      };
    }

    const resolvedActive: CardVariant = builtVariants[activeVariant]
      ? activeVariant
      : builtVariants.after_training
        ? "after_training"
        : "normal";
    if (!builtVariants.normal && !builtVariants.after_training) {
      throw new CardEditorValidationError("请至少为「特训前」或「特训后」设置一张整张卡面。");
    }

    return validateCustomCardManifest({
      format: CARD_FORMAT,
      schemaVersion: CARD_SCHEMA_VERSION,
      cardId,
      title: title.trim(),
      character: charKind === "official" ? { kind: "official", characterId: charId } : { kind: "custom", name: charCustomName.trim() },
      band: bandKind === "official"
        ? { kind: "official", bandId }
        : { kind: "custom", name: bandCustomName.trim(), ...(bandEmblem ? { emblem: bandEmblem } : {}) },
      rarity,
      attribute,
      activeVariant: resolvedActive,
      variants: builtVariants,
      stats: {
        performance: Math.max(0, Math.round(performance)),
        technique: Math.max(0, Math.round(technique)),
        visual: Math.max(0, Math.round(visual)),
      },
      ...(skillEnabled
        ? {
            skill: {
              name: skillName.trim(),
              description: skillDesc.trim(),
              durationSec: Math.max(0, Number(skillDuration) || 0),
              ...(onceEffects.length > 0 ? { onceEffects } : {}),
              timedEffects,
            },
          }
        : {}),
      ...(chibiKind === "official" ? { stageChibi: { kind: "official", assetCode: chibiCode.trim() } } : {}),
      ...(cutInText.trim() || cutInVoice
        ? {
            cutIn: {
              ...(cutInText.trim() ? { text: cutInText.trim() } : {}),
              ...(cutInVoice ? { voice: cutInVoice } : {}),
            },
          }
        : {}),
    });
  };

  const handleSave = async (): Promise<boolean> => {
    if (saving) return false;
    setError(null);
    setSaving(true);
    try {
      const manifest = validateAndBuildManifest();
      await saveCard(manifest, newMedia);
      setDirty(false);
      onSaved();
      return true;
    } catch (cause) {
      setError(cause instanceof CardEditorValidationError ? cause.message : formatCustomCardError(cause, "save_failed").message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty) {
      setConfirmLeaveOpen(true);
      return;
    }
    onClose();
  };

  const previewBand = useMemo(
    () => (bandKind === "official" ? { kind: "official" as const, bandId } : { kind: "custom" as const, name: bandCustomName || "自定义乐队", ...(bandEmblem ? { emblem: bandEmblem } : {}) }),
    [bandKind, bandId, bandCustomName, bandEmblem],
  );
  const previewName = formatCardDisplayName({
    title,
    character: charKind === "official" ? { kind: "official", characterId: charId } : { kind: "custom", name: charCustomName || "自定义角色" },
  });
  const thumbUrl = currentDraft.squareThumb ? previewUrls[currentDraft.squareThumb.sha256] ?? null : null;
  const fullUrl = currentDraft.fullArt ? previewUrls[currentDraft.fullArt.sha256] ?? null : null;
  const trimUrl = currentDraft.standingTrim ? previewUrls[currentDraft.standingTrim.sha256] ?? null : null;
  const emblemUrl = bandEmblem ? previewUrls[bandEmblem.sha256] ?? null : null;

  return (
    <>
      <StandardModal
        open={open}
        title={isEdit ? "编辑卡牌" : "新建卡牌"}
        cardClassName="card-library-modal"
        bodyClassName="card-library-body"
        onClose={requestClose}
        closeLabel="取消"
        closeDisabled={saving}
        actions={<OriginalButton tone="pink" disabled={saving} onClick={() => void handleSave()}>{saving ? "保存中……" : "保存"}</OriginalButton>}
      >
        {error && <p className="card-detail-warn" style={{ whiteSpace: "pre-line" }}>{error}</p>}
        <div className="card-editor-layout">
          <div className="card-editor-preview">
            <CardThumbnail
              artUrl={thumbUrl}
              alt={previewName}
              rarity={rarity}
              attribute={attribute}
              band={previewBand}
              customBandEmblemUrl={emblemUrl}
              variant={editVariant}
              size={160}
            />
            <div style={{ fontSize: 13, fontWeight: 700, color: "#3d333a", textAlign: "center", fontFamily: cardContentFontFamily(previewName) }}>{previewName}</div>
            <div ref={stagePreviewRef} className="card-editor-stage-preview" aria-label="首页与结算立绘位置预览">
              {fullUrl && <img className="bg" src={fullUrl} alt="" draggable={false} />}
              {trimUrl && (
                <div
                  className="card-editor-stage-portrait-frame"
                  style={{
                    left: `calc(50% + ${(PORTRAIT_LEFT / 1334) * 100}%)`,
                    height: `${(ORIGINAL_PORTRAIT_HEIGHT / 750) * 100}%`,
                  }}
                >
                  <img
                    className="card-editor-stage-portrait"
                    src={trimUrl}
                    alt=""
                    draggable={false}
                    style={{
                      transform: `translate(${currentDraft.portraitOffsetX * (stagePreviewHeight / 750)}px, ${currentDraft.portraitOffsetY * (stagePreviewHeight / 750)}px) scale(${currentDraft.portraitScale})`,
                    }}
                  />
                </div>
              )}
            </div>
            <p className="card-detail-note">※实时预览原作卡框与首页/结算立绘位置。</p>
          </div>

          <div className="card-editor-form">
            <section className="card-detail-section">
              <span className="card-detail-section-title">身份</span>
              <div className="card-editor-field">
                <span>卡牌称号</span>
                <OriginalFormInput
                  aria-label="卡牌称号"
                  placeholder="输入卡牌称号"
                  value={title}
                  style={{ fontFamily: cardContentFontFamily(title) }}
                  onChange={(e) => { setTitle(e.target.value); markDirty(); }}
                />
              </div>
              <div className="card-editor-row">
                <OriginalScrollPopupList label="稀有度" width={180} oneLine options={RARITY_OPTIONS} value={String(rarity)} onChange={(v) => { setRarity(Number(v) as CardRarity); markDirty(); }} />
                <OriginalScrollPopupList label="属性" width={224} oneLine options={ATTR_OPTIONS} value={attribute} onChange={(v) => { setAttribute(v as CardAttribute); markDirty(); }} />
              </div>
              <div className="card-editor-row">
                <span style={{ fontSize: 12, color: "#5b4d56" }}>角色</span>
                <OriginalScrollPopupList label="角色类型" width={220} oneLine options={CHAR_KIND_OPTIONS} value={charKind} onChange={(v) => { setCharKind(v as "official" | "custom"); markDirty(); }} />
                {charKind === "official" ? (
                  <OriginalScrollPopupList label="选择角色" width={220} oneLine options={CHAR_OPTIONS} value={String(charId)} onChange={(v) => { setCharId(Number(v)); markDirty(); }} />
                ) : (
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <OriginalFormInput aria-label="角色名称" placeholder="输入角色名称" value={charCustomName} style={{ fontFamily: cardContentFontFamily(charCustomName) }} onChange={(e) => { setCharCustomName(e.target.value); markDirty(); }} />
                  </div>
                )}
              </div>
              <div className="card-editor-row">
                <span style={{ fontSize: 12, color: "#5b4d56" }}>乐队</span>
                <OriginalScrollPopupList label="乐队类型" width={220} oneLine options={BAND_KIND_OPTIONS} value={bandKind} onChange={(v) => { setBandKind(v as "official" | "custom"); markDirty(); }} />
                {bandKind === "official" ? (
                  <OriginalScrollPopupList label="选择乐队" width={284} oneLine options={BAND_OPTIONS} value={String(bandId)} onChange={(v) => { setBandId(Number(v)); markDirty(); }} />
                ) : (
                  <>
                    <div style={{ flex: 1, minWidth: 150 }}>
                      <OriginalFormInput aria-label="乐队名称" placeholder="输入乐队名称" value={bandCustomName} style={{ fontFamily: cardContentFontFamily(bandCustomName) }} onChange={(e) => { setBandCustomName(e.target.value); markDirty(); }} />
                    </div>
                    <>
                      <OriginalButton tone="gray" className="card-btn-compact" onClick={() => emblemInputRef.current?.click()}>选择徽标</OriginalButton>
                      <input ref={emblemInputRef} type="file" accept="image/*" hidden onChange={(e) => { void handleUploadEmblem(e.target.files?.[0]); e.target.value = ""; }} />
                    </>
                    {bandEmblem && <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setBandEmblem(undefined); markDirty(); }}>清除</OriginalButton>}
                  </>
                )}
              </div>
            </section>

            <section className="card-detail-section">
              <span className="card-detail-section-title">卡面与立绘</span>
              <div className="card-editor-row">
                <OriginalTabSwitch
                  ariaLabel="编辑形态"
                  width={220}
                  tabs={VARIANT_TABS}
                  selected={editVariant}
                  onSelect={(next) => setEditVariant(next)}
                />
                <>
                  <OriginalButton tone="gray" className="card-btn-compact" onClick={() => fullArtInputRef.current?.click()}>导入并裁剪主图</OriginalButton>
                  <input ref={fullArtInputRef} type="file" accept="image/*" hidden onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setCropRequest({ file: f, variant: editVariant });
                    e.target.value = "";
                  }} />
                </>
                {variants[editVariant] && variantHasAnyImage(variants[editVariant]!) && (
                  <OriginalButton tone="gray" className="card-btn-compact" onClick={() => {
                      setVariants((prev) => {
                        const copy = { ...prev };
                        delete copy[editVariant];
                        return copy;
                      });
                      markDirty();
                    }}>
                    清除此形态
                  </OriginalButton>
                )}
              </div>
              <div className="card-editor-grid3">
                <div className="card-editor-effect-box">
                  <span style={{ fontSize: 12, fontWeight: 600 }}>整张卡面</span>
                  <span style={{ fontSize: 11, color: "#7d6d76" }}>{currentDraft.fullArt ? "已设置（1334×1002）" : "未设置"}</span>
                  <OriginalButton tone="gray" className="card-btn-compact" onClick={() => fullArtInputRef.current?.click()}>替换</OriginalButton>
                </div>
                <div className="card-editor-effect-box">
                  <span style={{ fontSize: 12, fontWeight: 600 }}>正方形头像</span>
                  <span style={{ fontSize: 11, color: "#7d6d76" }}>{currentDraft.squareThumb ? "已设置（180×180）" : "未设置"}</span>
                  <>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => thumbInputRef.current?.click()}>替换</OriginalButton>
                    <input ref={thumbInputRef} type="file" accept="image/*" hidden onChange={(e) => { void handleUploadThumb(e.target.files?.[0]); e.target.value = ""; }} />
                  </>
                </div>
                <div className="card-editor-effect-box">
                  <span style={{ fontSize: 12, fontWeight: 600 }}>透明立绘</span>
                  <span style={{ fontSize: 11, color: "#7d6d76" }}>{currentDraft.standingTrim ? "已设置" : "可选（未设置）"}</span>
                  <div className="card-editor-row">
                    <>
                      <OriginalButton tone="gray" className="card-btn-compact" onClick={() => trimInputRef.current?.click()}>替换</OriginalButton>
                      <input ref={trimInputRef} type="file" accept="image/*" hidden onChange={(e) => { void handleUploadTrim(e.target.files?.[0]); e.target.value = ""; }} />
                    </>
                    {currentDraft.standingTrim && (
                      <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { patchVariant(editVariant, { standingTrim: undefined }); markDirty(); }}>清除</OriginalButton>
                    )}
                  </div>
                </div>
              </div>
              <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "#5b4d56" }}>立绘位置与缩放</span>
                <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { patchVariant(editVariant, { portraitOffsetX: 0, portraitOffsetY: 0, portraitScale: 1 }); markDirty(); }}>
                  恢复默认
                </OriginalButton>
              </div>
              <div className="card-editor-steppers">
                <div className="card-editor-field">
                  <span>水平偏移</span>
                  <StepNumberField label="立绘水平偏移" value={currentDraft.portraitOffsetX} step={10} min={-400} max={400} integer onChange={(v) => { patchVariant(editVariant, { portraitOffsetX: v }); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>垂直偏移</span>
                  <StepNumberField label="立绘垂直偏移" value={currentDraft.portraitOffsetY} step={10} min={-400} max={400} integer onChange={(v) => { patchVariant(editVariant, { portraitOffsetY: v }); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>缩放比例</span>
                  <StepNumberField label="立绘缩放比例" value={currentDraft.portraitScale} step={0.05} min={0.5} max={2} onChange={(v) => { patchVariant(editVariant, { portraitScale: v }); markDirty(); }} />
                </div>
              </div>
            </section>

            <section className="card-detail-section">
              <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                <span className="card-detail-section-title">数值与技能</span>
                <OriginalButton tone="gray" className="card-btn-compact" onClick={() => {
                    const std = standardCardStatsForRarity(rarity);
                    setPerformance(std.performance);
                    setTechnique(std.technique);
                    setVisual(std.visual);
                    markDirty();
                  }}>
                  按星级填入标准值
                </OriginalButton>
              </div>
              <div className="card-editor-steppers">
                <div className="card-editor-field">
                  <span>演出</span>
                  <StepNumberField label="演出" value={performance} step={100} min={0} max={99999} integer onChange={(v) => { setPerformance(v); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>技巧</span>
                  <StepNumberField label="技巧" value={technique} step={100} min={0} max={99999} integer onChange={(v) => { setTechnique(v); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>形象</span>
                  <StepNumberField label="形象" value={visual} step={100} min={0} max={99999} integer onChange={(v) => { setVisual(v); markDirty(); }} />
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#6c5f68" }}>综合能力：{performance + technique + visual}</div>

              <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                <OriginalCheckBox label="启用技能" labelWidth={120} checked={skillEnabled} onChange={(next) => { setSkillEnabled(next); markDirty(); }} />
                {skillEnabled && (
                  <div className="card-editor-row">
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setSkillDuration(7); setOnceEffects([]); setTimedEffects([{ kind: "score_up", boostPct: 110, condition: { kind: "always" } }]); markDirty(); }}>模板：得分 +110%</OriginalButton>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setSkillDuration(7.5); setOnceEffects([]); setTimedEffects([{ kind: "score_up", boostPct: 60, condition: { kind: "always" } }, { kind: "judgment_upgrade", minJudgment: "great" }]); markDirty(); }}>模板：判定强化</OriginalButton>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setSkillDuration(7.5); setOnceEffects([{ kind: "life_delta", value: 450 }]); setTimedEffects([{ kind: "score_up", boostPct: 40, condition: { kind: "always" } }]); markDirty(); }}>模板：回血 + 加分</OriginalButton>
                  </div>
                )}
              </div>

              {skillEnabled && (
                <>
                  <div className="card-editor-grid2">
                    <div className="card-editor-field">
                      <span>技能名称</span>
                      <OriginalFormInput aria-label="技能名称" placeholder="输入技能名称" value={skillName} style={{ fontFamily: cardContentFontFamily(skillName) }} onChange={(e) => { setSkillName(e.target.value); markDirty(); }} />
                    </div>
                    <div className="card-editor-field">
                      <span>持续时间（秒）</span>
                      <StepNumberField label="持续时间" value={skillDuration} step={0.5} min={0} max={60} onChange={(v) => { setSkillDuration(v); markDirty(); }} />
                    </div>
                  </div>
                  <div className="card-editor-field">
                    <span>技能描述</span>
                    <OriginalFormInput aria-label="技能描述" placeholder="输入技能描述" value={skillDesc} style={{ fontFamily: cardContentFontFamily(skillDesc) }} onChange={(e) => { setSkillDesc(e.target.value); markDirty(); }} />
                  </div>

                  <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "#5b4d56" }}>瞬时效果</span>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setOnceEffects((prev) => [...prev, { kind: "life_delta", value: 450 }]); markDirty(); }}>添加效果</OriginalButton>
                  </div>
                  {onceEffects.map((effect, idx) => (
                    <div key={idx} className="card-editor-effect-box">
                      <div className="card-editor-row">
                        <OriginalScrollPopupList
                          label="瞬时类型"
                          width={216}
                          oneLine
                          options={[{ key: "heal", label: "回复生命" }, { key: "damage", label: "减少生命" }]}
                          value={effect.value >= 0 ? "heal" : "damage"}
                          onChange={(k) => {
                            const mag = Math.abs(effect.value) || 100;
                            setOnceEffects((prev) => prev.map((it, i) => (i === idx ? { ...it, value: k === "heal" ? mag : -mag } : it)));
                            markDirty();
                          }}
                        />
                        <StepNumberField
                          label="生命变化量"
                          value={Math.abs(effect.value)}
                          step={50}
                          min={0}
                          max={5000}
                          integer
                          onChange={(mag) => {
                            setOnceEffects((prev) => prev.map((it, i) => (i === idx ? { ...it, value: it.value >= 0 ? mag : -mag } : it)));
                            markDirty();
                          }}
                        />
                        <OriginalScrollPopupList
                          label="触发条件"
                          width={244}
                          oneLine
                          options={ONCE_COND_OPTIONS}
                          value={effect.condition?.kind ?? "always"}
                          onChange={(k) => {
                            const cond = k === "life_at_least" || k === "life_below" ? { kind: k as "life_at_least" | "life_below", life: 900 } : { kind: "always" as const };
                            setOnceEffects((prev) => prev.map((it, i) => (i === idx ? { ...it, condition: cond } : it)));
                            markDirty();
                          }}
                        />
                        {effect.condition && "life" in effect.condition && (
                          <StepNumberField
                            label="生命值阈值"
                            value={effect.condition.life}
                            step={50}
                            min={0}
                            max={5000}
                            integer
                            onChange={(life) => {
                              setOnceEffects((prev) => prev.map((it, i) => (
                                i === idx && it.condition && "life" in it.condition
                                  ? { ...it, condition: { kind: it.condition.kind, life } }
                                  : it
                              )));
                              markDirty();
                            }}
                          />
                        )}
                        <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setOnceEffects((prev) => prev.filter((_, i) => i !== idx)); markDirty(); }}>移除</OriginalButton>
                      </div>
                    </div>
                  ))}

                  <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "#5b4d56" }}>持续效果</span>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setTimedEffects((prev) => [...prev, { kind: "score_up", boostPct: 100, condition: { kind: "always" } }]); markDirty(); }}>添加效果</OriginalButton>
                  </div>
                  {timedEffects.map((effect, idx) => (
                    <div key={idx} className="card-editor-effect-box">
                      <div className="card-editor-row">
                        <OriginalScrollPopupList
                          label="持续类型"
                          width={248}
                          oneLine
                          options={TIMED_KIND_OPTIONS}
                          value={effect.kind}
                          onChange={(k) => {
                            const next: TimedEffect = k === "score_up"
                              ? { kind: "score_up", boostPct: 100, condition: { kind: "always" } }
                              : k === "judgment_upgrade"
                                ? { kind: "judgment_upgrade", minJudgment: "great" }
                                : k === "damage_shield"
                                  ? { kind: "damage_shield" }
                                  : { kind: "never_die" };
                            setTimedEffects((prev) => prev.map((it, i) => (i === idx ? next : it)));
                            markDirty();
                          }}
                        />
                        {effect.kind === "score_up" && (
                          <>
                            <StepNumberField
                              label="提升比例（%）"
                              value={effect.boostPct}
                              step={5}
                              min={0}
                              max={500}
                              onChange={(boostPct) => {
                                setTimedEffects((prev) => prev.map((it, i) => {
                                  if (i !== idx || it.kind !== "score_up") return it;
                                  const perfectStack = it.perfectStack && boostPct > it.perfectStack.maxBoostPct
                                    ? { ...it.perfectStack, maxBoostPct: boostPct }
                                    : it.perfectStack;
                                  return { ...it, boostPct, ...(perfectStack ? { perfectStack } : {}) };
                                }));
                                markDirty();
                              }}
                            />
                            <OriginalScrollPopupList
                              label="得分条件"
                              width={288}
                              oneLine
                              options={SCORE_COND_OPTIONS}
                              value={effect.condition.kind}
                              onChange={(k) => {
                                const cond: ScoreCondition = k === "life_at_least" || k === "life_below"
                                  ? { kind: k, life: 900 }
                                  : { kind: k as "always" | "perfect_only" | "until_great_or_below" };
                                setTimedEffects((prev) => prev.map((it, i) => (i === idx && it.kind === "score_up" ? { ...it, condition: cond } : it)));
                                markDirty();
                              }}
                            />
                            {"life" in effect.condition && (
                              <StepNumberField
                                label="生命值阈值"
                                value={effect.condition.life}
                                step={50}
                                min={0}
                                max={5000}
                                integer
                                onChange={(life) => {
                                  setTimedEffects((prev) => prev.map((it, i) => (
                                    i === idx && it.kind === "score_up" && "life" in it.condition
                                      ? { ...it, condition: { kind: it.condition.kind, life } }
                                      : it
                                  )));
                                  markDirty();
                                }}
                              />
                            )}
                          </>
                        )}
                        {effect.kind === "judgment_upgrade" && (
                          <OriginalScrollPopupList
                            label="判定下限"
                            width={220}
                            oneLine
                            options={JUDGE_OPTIONS}
                            value={effect.minJudgment}
                            onChange={(v) => {
                              setTimedEffects((prev) => prev.map((it, i) => (i === idx && it.kind === "judgment_upgrade" ? { ...it, minJudgment: v as "great" | "good" | "bad" } : it)));
                              markDirty();
                            }}
                          />
                        )}
                        <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setTimedEffects((prev) => prev.filter((_, i) => i !== idx)); markDirty(); }}>移除</OriginalButton>
                      </div>
                      {effect.kind === "score_up" && (
                        <div className="card-editor-row">
                          <OriginalScrollPopupList
                            label="GREAT 以下处理"
                            width={256}
                            oneLine
                            options={GREAT_BELOW_OPTIONS}
                            value={effect.greatOrBelow ?? ""}
                            onChange={(raw) => {
                              setTimedEffects((prev) => prev.map((it, i) => {
                                if (i !== idx || it.kind !== "score_up") return it;
                                if (raw === "") {
                                  const { greatOrBelow: _r, ...rest } = it;
                                  return rest;
                                }
                                return { ...it, greatOrBelow: raw as "half" | "zero" };
                              }));
                              markDirty();
                            }}
                          />
                          <OriginalCheckBox
                            label="PERFECT 叠加"
                            labelWidth={150}
                            checked={effect.perfectStack !== undefined}
                            onChange={(checked) => {
                              setTimedEffects((prev) => prev.map((it, i) => {
                                if (i !== idx || it.kind !== "score_up") return it;
                                if (!checked) {
                                  const { perfectStack: _r, ...rest } = it;
                                  return rest;
                                }
                                return { ...it, perfectStack: { addPct: 5, maxBoostPct: Math.max(it.boostPct + 20, 120) } };
                              }));
                              markDirty();
                            }}
                          />
                          {effect.perfectStack && (
                            <>
                              <span style={{ fontSize: 12, color: "#5b4d56" }}>每次</span>
                              <StepNumberField label="每次提升（%）" value={effect.perfectStack.addPct} step={0.5} min={0.5} max={100} onChange={(addPct) => {
                                setTimedEffects((prev) => prev.map((it, i) => (
                                  i === idx && it.kind === "score_up" && it.perfectStack ? { ...it, perfectStack: { ...it.perfectStack, addPct } } : it
                                )));
                                markDirty();
                              }} />
                              <span style={{ fontSize: 12, color: "#5b4d56" }}>最高</span>
                              <StepNumberField label="最高提升（%）" value={effect.perfectStack.maxBoostPct} step={5} min={effect.boostPct} max={500} onChange={(maxBoostPct) => {
                                setTimedEffects((prev) => prev.map((it, i) => (
                                  i === idx && it.kind === "score_up" && it.perfectStack ? { ...it, perfectStack: { ...it.perfectStack, maxBoostPct } } : it
                                )));
                                markDirty();
                              }} />
                            </>
                          )}
                          <OriginalScrollPopupList
                            label="统一加成"
                            width={236}
                            oneLine
                            options={UNIFICATION_OPTIONS}
                            value={effect.unificationBonus?.condition ?? ""}
                            onChange={(raw) => {
                              setTimedEffects((prev) => prev.map((it, i) => {
                                if (i !== idx || it.kind !== "score_up") return it;
                                if (raw === "") {
                                  const { unificationBonus: _r, ...rest } = it;
                                  return rest;
                                }
                                // Default total boost = base + 15 once when turning on.
                                const initialBoost = it.unificationBonus ? it.unificationBonus.boostPct : it.boostPct + 15;
                                if (raw === "same_band") {
                                  return { ...it, unificationBonus: { condition: "same_band", bandId: bandKind === "official" ? bandId : 1, boostPct: initialBoost } };
                                }
                                return { ...it, unificationBonus: { condition: "same_attribute", attribute, boostPct: initialBoost } };
                              }));
                              markDirty();
                            }}
                          />
                          {effect.unificationBonus?.condition === "same_band" && (
                            <OriginalScrollPopupList
                              label="目标乐队"
                              width={284}
                              oneLine
                              options={BAND_OPTIONS}
                              value={String(effect.unificationBonus.bandId)}
                              onChange={(v) => {
                                setTimedEffects((prev) => prev.map((it, i) => (
                                  i === idx && it.kind === "score_up" && it.unificationBonus?.condition === "same_band"
                                    ? { ...it, unificationBonus: { ...it.unificationBonus, bandId: Number(v) } }
                                    : it
                                )));
                                markDirty();
                              }}
                            />
                          )}
                          {effect.unificationBonus?.condition === "same_attribute" && (
                            <OriginalScrollPopupList
                              label="目标属性"
                              width={224}
                              oneLine
                              options={ATTR_OPTIONS}
                              value={effect.unificationBonus.attribute}
                              onChange={(v) => {
                                setTimedEffects((prev) => prev.map((it, i) => (
                                  i === idx && it.kind === "score_up" && it.unificationBonus?.condition === "same_attribute"
                                    ? { ...it, unificationBonus: { ...it.unificationBonus, attribute: v as CardAttribute } }
                                    : it
                                )));
                                markDirty();
                              }}
                            />
                          )}
                          {effect.unificationBonus && (
                            <>
                              <span style={{ fontSize: 12, color: "#5b4d56" }}>总比例（%）</span>
                              <StepNumberField
                                label="统一加成总比例（%）"
                                value={effect.unificationBonus.boostPct}
                                step={5}
                                min={0}
                                max={500}
                                onChange={(boostPct) => {
                                  setTimedEffects((prev) => prev.map((it, i) => (
                                    i === idx && it.kind === "score_up" && it.unificationBonus
                                      ? { ...it, unificationBonus: { ...it.unificationBonus, boostPct } }
                                      : it
                                  )));
                                  markDirty();
                                }}
                              />
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  <p className="card-detail-note">※同时满足多项得分提升时，取最高值生效，不相加。</p>
                </>
              )}
            </section>

            <section className="card-detail-section">
              <span className="card-detail-section-title">舞台小人与切入</span>
              <p className="card-detail-note">※三维数值、技能、舞台小人与切入内容会随卡牌保存和导出，当前演出中不生效。</p>
              <div className="card-editor-row">
                <OriginalTabSwitch
                  ariaLabel="舞台小人"
                  width={230}
                  tabs={CHIBI_TABS}
                  selected={chibiKind}
                  onSelect={(next) => { setChibiKind(next); markDirty(); }}
                />
                {chibiKind === "official" && (
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <OriginalFormInput
                      aria-label="服装代号"
                      placeholder="输入官方服装代号"
                      value={chibiCode}
                      onChange={(e) => { setChibiCode(e.target.value); markDirty(); }}
                    />
                  </div>
                )}
              </div>
              <div className="card-editor-field">
                <span>切入台词</span>
                <OriginalFormInput
                  aria-label="切入台词"
                  placeholder="输入切入台词"
                  value={cutInText}
                  style={{ fontFamily: cardContentFontFamily(cutInText) }}
                  onChange={(e) => { setCutInText(e.target.value); markDirty(); }}
                />
              </div>
              <div className="card-editor-row">
                <>
                  <OriginalButton tone="gray" className="card-btn-compact" onClick={() => voiceInputRef.current?.click()}>选择语音</OriginalButton>
                  <input ref={voiceInputRef} type="file" accept="audio/ogg,audio/mpeg,audio/wav,audio/mp4,.ogg,.mp3,.wav,.m4a" hidden onChange={(e) => { void handleUploadVoice(e.target.files?.[0]); e.target.value = ""; }} />
                </>
                {cutInVoice && (
                  <>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={toggleVoicePreview}>{playingVoice ? "停止" : "试听"}</OriginalButton>
                    <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { setCutInVoice(undefined); markDirty(); }}>清除</OriginalButton>
                  </>
                )}
              </div>
              <div className="card-editor-row" style={{ justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "#5b4d56" }}>切入位置与缩放</span>
                <OriginalButton tone="gray" className="card-btn-compact" onClick={() => { patchVariant(editVariant, { cutInX: 0, cutInY: 0, cutInScale: 1 }); markDirty(); }}>
                  恢复默认
                </OriginalButton>
              </div>
              <div className="card-editor-steppers">
                <div className="card-editor-field">
                  <span>水平偏移</span>
                  <StepNumberField label="切入水平偏移" value={currentDraft.cutInX} step={5} min={-1000} max={1000} integer onChange={(v) => { patchVariant(editVariant, { cutInX: v }); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>垂直偏移</span>
                  <StepNumberField label="切入垂直偏移" value={currentDraft.cutInY} step={5} min={-1000} max={1000} integer onChange={(v) => { patchVariant(editVariant, { cutInY: v }); markDirty(); }} />
                </div>
                <div className="card-editor-field">
                  <span>缩放比例</span>
                  <StepNumberField label="切入缩放比例" value={currentDraft.cutInScale} step={0.05} min={0.1} max={3} onChange={(v) => { patchVariant(editVariant, { cutInScale: v }); markDirty(); }} />
                </div>
              </div>
            </section>
          </div>
        </div>
      </StandardModal>

      <CardCropModal
        open={cropRequest !== null}
        file={cropRequest?.file ?? null}
        onCancel={() => setCropRequest(null)}
        onApply={(result) => void handleCropApplied(result)}
      />

      <OriginalChoiceDialog
        open={confirmLeaveOpen}
        title="警告"
        message={"当前卡牌有未保存的修改。\n离开前是否保存？"}
        onClose={() => setConfirmLeaveOpen(false)}
        choices={[
          { label: "取消", action: () => setConfirmLeaveOpen(false) },
          { label: "不保存", action: () => { setConfirmLeaveOpen(false); onClose(); } },
          {
            label: "保存",
            tone: "pink",
            action: () => {
              setConfirmLeaveOpen(false);
              void handleSave().then((ok) => { if (ok) onClose(); });
            },
          },
        ]}
      />
    </>
  );
}
