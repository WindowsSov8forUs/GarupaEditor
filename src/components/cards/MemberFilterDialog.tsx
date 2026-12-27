import { useEffect, useMemo, useRef, useState } from "react";
import cardProfile from "../../data/originalCardPagesProfile.json";
import {
  CARD_ATTRIBUTE_LABELS,
  CARD_SKILL_CATEGORY_LABELS,
  CARD_SORT_BY_LABELS,
  DEFAULT_MY_CARDS_FILTER,
  DEFAULT_OFFICIAL_CARDS_FILTER,
  MY_CARD_SORT_OPTIONS,
  OFFICIAL_BAND_METAS,
  OFFICIAL_CARD_SORT_OPTIONS,
  cardContentFontFamily,
  getCardBandCharacterKey,
  resolveBandName,
  type CardCategoryFilterState,
  type CardSkillCategory,
  type CardSortBy,
  type MyCardFilterState,
  type OfficialCardFilterState,
} from "../../cards/cardDisplayMeta";
import type { StoredCustomCard } from "../../cards/cardLibrary";
import type { CardAttribute, CardRarity } from "../../cards/manifest";
import { OriginalAuthoredDialog } from "../OriginalAuthoredDialog";
import { OriginalPrefabModel, type OriginalPrefab } from "../originalPrefabModel";
import { OriginalPrefabView, type OriginalViewBindings } from "../OriginalPrefabView";
import { OriginalScrollBar } from "../OriginalScrollBar";
import "./cardPages.css";

const DECK_SORT_PREFAB = cardProfile.prefabs.deckSortDialog as unknown as OriginalPrefab;
const SKILL_FILTER_PREFAB = cardProfile.prefabs.deckSortSkillFilter as unknown as OriginalPrefab;
const BAND_GROUP_PREFAB = cardProfile.prefabs.characterFilterBandGroup as unknown as OriginalPrefab;
const CHAR_CHECK_PREFAB = cardProfile.prefabs.characterFilterCheckButton as unknown as OriginalPrefab;
const RADIO_PREFAB = cardProfile.prefabs.starUiRadioButton as unknown as OriginalPrefab;
const WINDOW_FRAME_COMPONENT_ID = 608;

const DECK_SORT_BASE = new OriginalPrefabModel(DECK_SORT_PREFAB);
const SKILL_FILTER_BASE = new OriginalPrefabModel(SKILL_FILTER_PREFAB);
const BAND_GROUP_BASE = new OriginalPrefabModel(BAND_GROUP_PREFAB);

function reorderButtonComponents(prefab: OriginalPrefab, orderedNodeIds: readonly number[]): OriginalPrefab {
  const rank = new Map(orderedNodeIds.map((id, idx) => [id, idx]));
  const buttons = prefab.components
    .filter((c) => c.kind === "StarUIButton" && rank.has(c.node))
    .sort((a, b) => (rank.get(a.node) ?? 0) - (rank.get(b.node) ?? 0));
  let cursor = 0;
  return {
    ...prefab,
    components: prefab.components.map((c) =>
      c.kind === "StarUIButton" && rank.has(c.node) ? buttons[cursor++]! : c,
    ),
  };
}

// Single source of truth for the 7 skill categories mapped onto deckSortSkillFilter (row-major Tab order).
const SKILL_SLOT_MAP: readonly { key: CardSkillCategory; cbId: number; lblId: number; nodeId: number; colId: number }[] = [
  { key: "score_up", cbId: 172, lblId: 169, nodeId: 36, colId: 114 },
  { key: "perfect_score_up", cbId: 178, lblId: 181, nodeId: 40, colId: 118 },
  { key: "life_recover", cbId: 131, lblId: 128, nodeId: 13, colId: 102 },
  { key: "judgment_upgrade", cbId: 183, lblId: 185, nodeId: 37, colId: 115 },
  { key: "damage_shield", cbId: 160, lblId: 163, nodeId: 29, colId: 111 },
  { key: "never_die", cbId: 124, lblId: 123, nodeId: 9, colId: 98 },
  { key: "none", cbId: 146, lblId: 148, nodeId: 19, colId: 109 },
];

const ORDERED_SKILL_FILTER_PREFAB = reorderButtonComponents(
  SKILL_FILTER_PREFAB,
  SKILL_SLOT_MAP.map((slot) => slot.nodeId),
);

const SUB_FILTER_HEADER = DECK_SORT_BASE.subtree(216);
const SUB_ATTR_FILTER = reorderButtonComponents(DECK_SORT_BASE.subtree(236), [220, 31, 37, 157]);
const SUB_RARITY_FILTER = reorderButtonComponents(DECK_SORT_BASE.subtree(131), [213, 61, 202, 182, 47]);
const SUB_CHAR_HEADER = DECK_SORT_BASE.subtree(78);
const SUB_ALL_SELECT_BTN = DECK_SORT_BASE.subtree(141);
const SUB_DETAIL_HEADER = DECK_SORT_BASE.subtree(237);
const SUB_EPISODE_CAPTION = DECK_SORT_BASE.subtree(196);
const SUB_SORT_HEADER = DECK_SORT_BASE.subtree(18);
const SUB_SINGLE_CHECKBOX = SKILL_FILTER_BASE.subtree(36);
const SUB_DOT_LINE = BAND_GROUP_BASE.subtree(6);

// Scroll viewport coordinates in deckSortDialog (1064x680 center-origin Y-up).
const SCROLL_LEFT = -512;
const SCROLL_TOP = -258;
const SCROLL_VIEW_WIDTH = 1016.5;
const SCROLL_VIEW_HEIGHT = 465;
const SCROLL_ORIGIN_Y_UP = 258;

const place = (worldX: number, worldY: number) => ({
  position: "absolute" as const,
  left: 512 + worldX,
  top: SCROLL_ORIGIN_Y_UP - worldY,
});

// Band order matching the game's member sort dialog.
const DIALOG_BAND_ORDER: readonly number[] = [1, 2, 4, 5, 3, 21, 18, 45];

const BAND_CHARACTER_IDS: Readonly<Record<number, readonly number[]>> = Object.freeze({
  1: [1, 2, 3, 4, 5],
  2: [6, 7, 8, 9, 10],
  3: [11, 12, 13, 14, 15],
  4: [16, 17, 18, 19, 20],
  5: [21, 22, 23, 24, 25],
  18: [31, 32, 33, 34, 35],
  21: [26, 27, 28, 29, 30],
  45: [36, 37, 38, 39, 40],
});

const CHARACTER_SHORT_NAMES: Readonly<Record<number, string>> = Object.freeze({
  1: "香澄", 2: "多惠", 3: "里美", 4: "沙绫", 5: "有咲",
  6: "兰", 7: "摩卡", 8: "绯玛丽", 9: "巴", 10: "鸫",
  11: "心", 12: "薰", 13: "育美", 14: "花音", 15: "美咲",
  16: "彩", 17: "日菜", 18: "千圣", 19: "麻弥", 20: "伊芙",
  21: "友希那", 22: "纱夜", 23: "莉莎", 24: "亚子", 25: "燐子",
  26: "真白", 27: "透子", 28: "七深", 29: "筑紫", 30: "瑠唯",
  31: "瑞依", 32: "六花", 33: "益木", 34: "令王那", 35: "知由",
  36: "灯", 37: "爱音", 38: "乐奈", 39: "爽世", 40: "立希",
});

const BAND_META_BY_ID = new Map(OFFICIAL_BAND_METAS.map((item) => [item.bandId, item]));
const ALL_OFFICIAL_CHAR_KEYS = DIALOG_BAND_ORDER.flatMap((bandId) =>
  (BAND_CHARACTER_IDS[bandId] ?? []).map((id) => `official:${id}`),
);



const UNUSED_SKILL_SLOT_NODE = 43;

const SORT_COLS = 4;
const SORT_FIRST_X = -476;
const SORT_COL_STEP = 207;
const SORT_ROW_STEP = 80;
const SORT_FIRST_ROW_OFFSET = 50;

function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function truncateLabel(text: string, maxUnits: number): string {
  let units = 0;
  let out = "";
  for (const ch of text) {
    const w = ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
    if (units + w > maxUnits) return `${out}…`;
    units += w;
    out += ch;
  }
  return text;
}

function BandRowView({
  bandName,
  buttonLabel,
  allSelected,
  hideDotLine = false,
  worldY,
  onToggleBand,
}: {
  bandName: string;
  buttonLabel: string;
  allSelected: boolean;
  hideDotLine?: boolean;
  worldY: number;
  onToggleBand: () => void;
}) {
  const model = useMemo(
    () =>
      new OriginalPrefabModel(BAND_GROUP_PREFAB, {
        nodes: {
          1: { active: allSelected },
          4: { active: !allSelected },
          6: { active: !hideDotLine },
        },
        components: {
          28: { mText: bandName, mMaxLineCount: 1, mOverflow: 0 },
          25: { mText: buttonLabel, mMaxLineCount: 1 },
        },
      }),
    [allSelected, bandName, buttonLabel, hideDotLine],
  );
  const bindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        34: { action: onToggleBand, label: `${bandName} ${buttonLabel}` },
      },
    }),
    [bandName, buttonLabel, onToggleBand],
  );
  return (
    <div style={{ ...place(-261, worldY), zIndex: 2 }}>
      <OriginalPrefabView model={model} root={8} bindings={bindings} />
    </div>
  );
}

function CharCheckCell({
  charId,
  checked,
  worldX,
  worldY,
  onToggle,
}: {
  charId: number;
  checked: boolean;
  worldX: number;
  worldY: number;
  onToggle: () => void;
}) {
  const shortName = CHARACTER_SHORT_NAMES[charId] ?? `#${charId}`;
  const spriteName = `icon_character${String(charId).padStart(3, "0")}`;
  const model = useMemo(
    () =>
      new OriginalPrefabModel(CHAR_CHECK_PREFAB, {
        nodes: {
          7: { active: checked },
          1: { active: !checked },
        },
        components: {
          20: { mSpriteName: spriteName },
          22: { mText: shortName, mMaxLineCount: 1, mWidth: 56 },
        },
      }),
    [checked, shortName, spriteName],
  );
  const bindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        24: { action: onToggle, role: "checkbox", selected: checked, label: shortName },
      },
    }),
    [checked, onToggle, shortName],
  );
  return (
    <div style={{ ...place(worldX, worldY), zIndex: 3 }}>
      <OriginalPrefabView model={model} root={5} bindings={bindings} />
    </div>
  );
}

function SingleCheckBoxView({
  label,
  checked,
  worldX,
  worldY,
  scale = 1,
  labelWidth = 320,
  tooltip,
  labelFontFamily,
  onToggle,
}: {
  label: string;
  checked: boolean;
  worldX: number;
  worldY: number;
  scale?: number;
  labelWidth?: number;
  tooltip?: string;
  labelFontFamily?: string;
  onToggle: () => void;
}) {
  const model = useMemo(
    () =>
      new OriginalPrefabModel(SUB_SINGLE_CHECKBOX, {
        nodes: {
          36: { scaleX: scale, scaleY: scale },
        },
        components: {
          114: { m_Size: { x: 380, y: 52 }, m_Offset: { x: 160, y: 0 } },
          169: { mText: label, mMaxLineCount: 1, mWidth: labelWidth },
        },
      }),
    [label, labelWidth, scale],
  );
  const bindings = useMemo<OriginalViewBindings>(
    () => ({
      fontFamilies: labelFontFamily ? { 169: labelFontFamily } : undefined,
      checkboxes: {
        172: { checked, onChange: () => onToggle() },
      },
    }),
    [checked, labelFontFamily, onToggle],
  );
  return (
    <div title={tooltip} style={{ ...place(worldX, worldY), zIndex: 3 }}>
      <OriginalPrefabView model={model} root={36} bindings={bindings} />
    </div>
  );
}

function SortRadioCell({
  index,
  label,
  selected,
  worldX,
  worldY,
  onSelect,
}: {
  index: number;
  label: string;
  selected: boolean;
  worldX: number;
  worldY: number;
  onSelect: () => void;
}) {
  const model = useMemo(
    () =>
      new OriginalPrefabModel(RADIO_PREFAB, {
        nodes: {
          1: { active: selected },
        },
        components: {
          9: { m_Size: { x: 204, y: 60 }, m_Offset: { x: 80, y: 0 } },
          14: { mText: label, mFontSize: 22, mMaxLineCount: 1, mWidth: 160 },
        },
      }),
    [label, selected],
  );
  const bindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        13: { action: onSelect, role: "radio", selected, navigationIndex: index, label },
      },
    }),
    [index, label, onSelect, selected],
  );
  return (
    <div style={{ ...place(worldX, worldY), zIndex: 3 }}>
      <OriginalPrefabView model={model} root={2} bindings={bindings} />
    </div>
  );
}

export type MemberFilterDialogProps =
  | {
      readonly open: boolean;
      readonly category: "mine";
      readonly value: MyCardFilterState;
      readonly myCards: readonly StoredCustomCard[];
      readonly onApply: (next: MyCardFilterState) => void;
      readonly onClose: () => void;
    }
  | {
      readonly open: boolean;
      readonly category: "official";
      readonly value: OfficialCardFilterState;
      readonly myCards: readonly StoredCustomCard[];
      readonly onApply: (next: OfficialCardFilterState) => void;
      readonly onClose: () => void;
    };

export function MemberFilterDialog(props: MemberFilterDialogProps) {
  const { open, category, value, myCards, onClose } = props;
  const [draft, setDraft] = useState<CardCategoryFilterState<CardSortBy>>(value);
  const [charSectionOpen, setCharSectionOpen] = useState(true);
  const [detailSectionOpen, setDetailSectionOpen] = useState(true);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    if (!open) return;
    setDraft(value);
    if (scrollEl) scrollEl.scrollTop = 0;
  }, [open, value, scrollEl]);

  const customCharacterItems = useMemo(() => {
    if (category !== "mine") return [];
    const seen = new Map<string, { key: string; label: string }>();
    for (const card of myCards) {
      if (card.manifest.character.kind !== "custom") continue;
      const key = getCardBandCharacterKey(card.manifest.band, card.manifest.character);
      if (seen.has(key)) continue;
      const bandName = resolveBandName(card.manifest.band);
      seen.set(key, { key, label: `${card.manifest.character.name}（${bandName}）` });
    }
    return Array.from(seen.values());
  }, [category, myCards]);

  const sortOptions: readonly CardSortBy[] = category === "mine" ? MY_CARD_SORT_OPTIONS : OFFICIAL_CARD_SORT_OPTIONS;

  const dialogModel = useMemo(
    () =>
      new OriginalPrefabModel(DECK_SORT_PREFAB, {
        nodes: {
          2: { active: false },
          3: { active: false },
          15: { active: false },
        },
        components: {
          609: { mText: "成员显示" },
          887: { mText: "恢复默认值" },
          760: { mText: "取消" },
          655: { mText: "确定" },
        },
      }),
    [],
  );

  const dialogBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        811: {
          action: () => {
            const p = propsRef.current;
            const base = p.category === "mine" ? DEFAULT_MY_CARDS_FILTER : DEFAULT_OFFICIAL_CARDS_FILTER;
            setDraft((prev) => ({ ...base, keyword: prev.keyword }));
          },
        },
        688: { action: () => propsRef.current.onClose() },
        714: {
          action: () => {
            const p = propsRef.current;
            const current = draftRef.current;
            if (p.category === "mine") {
              const sortBy = MY_CARD_SORT_OPTIONS.includes(current.sortBy as MyCardFilterState["sortBy"])
                ? (current.sortBy as MyCardFilterState["sortBy"])
                : DEFAULT_MY_CARDS_FILTER.sortBy;
              p.onApply({ ...current, sortBy });
            } else {
              const sortBy = OFFICIAL_CARD_SORT_OPTIONS.includes(current.sortBy as OfficialCardFilterState["sortBy"])
                ? (current.sortBy as OfficialCardFilterState["sortBy"])
                : DEFAULT_OFFICIAL_CARDS_FILTER.sortBy;
              p.onApply({ ...current, sortBy, selectedOnly: false });
            }
            p.onClose();
          },
        },
      },
    }),
    [],
  );

  // Static authored section headers & filter groups
  const filterHeaderModel = useMemo(
    () => new OriginalPrefabModel(SUB_FILTER_HEADER, { components: { 772: { mText: "筛选" } } }),
    [],
  );
  const attrModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_ATTR_FILTER, {
        components: {
          895: { mText: "种类" },
          586: { m_Size: { x: 204, y: 60 }, m_Offset: { x: 76, y: 0 } },
          519: { m_Size: { x: 204, y: 60 }, m_Offset: { x: 76, y: 0 } },
          524: { m_Size: { x: 204, y: 60 }, m_Offset: { x: 76, y: 0 } },
          566: { m_Size: { x: 204, y: 60 }, m_Offset: { x: 76, y: 0 } },
          881: { mText: CARD_ATTRIBUTE_LABELS.powerful, mWidth: 118, mMaxLineCount: 1, mFontSize: 20 },
          625: { mText: CARD_ATTRIBUTE_LABELS.cool, mWidth: 118, mMaxLineCount: 1, mFontSize: 20 },
          643: { mText: CARD_ATTRIBUTE_LABELS.pure, mWidth: 118, mMaxLineCount: 1, mFontSize: 20 },
          795: { mText: CARD_ATTRIBUTE_LABELS.happy, mWidth: 118, mMaxLineCount: 1, mFontSize: 20 },
        },
      }),
    [],
  );
  const attrBindings = useMemo<OriginalViewBindings>(() => {
    const bind = (key: CardAttribute) => ({
      checked: draft.attributes.includes(key),
      onChange: () => setDraft((prev) => ({ ...prev, attributes: toggleValue(prev.attributes, key) })),
    });
    return {
      checkboxes: {
        879: bind("powerful"),
        627: bind("cool"),
        640: bind("pure"),
        794: bind("happy"),
      },
    };
  }, [draft.attributes]);

  const rarityModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_RARITY_FILTER, {
        components: {
          874: { mText: "稀有度" },
          579: { m_Size: { x: 150, y: 60 }, m_Offset: { x: 45, y: 0 } },
          530: { m_Size: { x: 130, y: 60 }, m_Offset: { x: 35, y: 0 } },
          575: { m_Size: { x: 130, y: 60 }, m_Offset: { x: 35, y: 0 } },
          571: { m_Size: { x: 130, y: 60 }, m_Offset: { x: 35, y: 0 } },
          527: { m_Size: { x: 110, y: 60 }, m_Offset: { x: 25, y: 0 } },
        },
      }),
    [],
  );
  const rarityBindings = useMemo<OriginalViewBindings>(() => {
    const bind = (key: CardRarity) => ({
      checked: draft.rarities.includes(key),
      label: `${key}星`,
      onChange: () => setDraft((prev) => ({ ...prev, rarities: toggleValue(prev.rarities, key) })),
    });
    return {
      checkboxes: {
        867: bind(5),
        661: bind(4),
        843: bind(3),
        818: bind(2),
        648: bind(1),
      },
    };
  }, [draft.rarities]);

  const charHeaderModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_CHAR_HEADER, {
        nodes: {
          119: { active: !charSectionOpen },
          138: { active: charSectionOpen },
        },
        components: { 773: { mText: "角色筛选" } },
      }),
    [charSectionOpen],
  );
  const charHeaderBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        800: {
          action: () => setCharSectionOpen((prev) => !prev),
          label: charSectionOpen ? "收起角色筛选" : "展开角色筛选",
        },
      },
    }),
    [charSectionOpen],
  );

  const allCustomSelected =
    customCharacterItems.length > 0 && customCharacterItems.every((item) => draft.characters.includes(item.key));
  const allSelectableChars = [...ALL_OFFICIAL_CHAR_KEYS, ...customCharacterItems.map((item) => item.key)];
  const allCharsSelected = allSelectableChars.every((k) => draft.characters.includes(k));

  const allSelectModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_ALL_SELECT_BTN, {
        nodes: {
          135: { active: allCharsSelected },
          219: { active: !allCharsSelected },
        },
        components: { 856: { mText: "选择全部" } },
      }),
    [allCharsSelected],
  );
  const allSelectBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        771: {
          action: () =>
            setDraft((prev) => ({
              ...prev,
              characters: allCharsSelected ? [] : allSelectableChars,
            })),
          label: "选择全部",
        },
      },
    }),
    [allCharsSelected, allSelectableChars],
  );

  const detailHeaderModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_DETAIL_HEADER, {
        nodes: {
          32: { active: !detailSectionOpen },
          167: { active: detailSectionOpen },
        },
        components: { 644: { mText: "限制条件" } },
      }),
    [detailSectionOpen],
  );
  const detailHeaderBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        751: {
          action: () => setDetailSectionOpen((prev) => !prev),
          label: detailSectionOpen ? "收起限制条件" : "展开限制条件",
        },
      },
    }),
    [detailSectionOpen],
  );

  const skillFilterModel = useMemo(() => {
    const components: Record<number, Record<string, unknown>> = { 135: { mText: "技能" } };
    for (const slot of SKILL_SLOT_MAP) {
      components[slot.colId] = { m_Size: { x: 380, y: 64 }, m_Offset: { x: 160, y: 0 } };
      components[slot.lblId] = {
        mText: CARD_SKILL_CATEGORY_LABELS[slot.key],
        mFontSize: 22,
        mHeight: 78,
        mMaxLineCount: 0,
      };
    }
    return new OriginalPrefabModel(ORDERED_SKILL_FILTER_PREFAB, {
      nodes: { [UNUSED_SKILL_SLOT_NODE]: { active: false } },
      components,
    });
  }, []);
  const skillFilterBindings = useMemo<OriginalViewBindings>(() => {
    const checkboxes: Record<number, { checked: boolean; label: string; onChange: () => void }> = {};
    for (const slot of SKILL_SLOT_MAP) {
      checkboxes[slot.cbId] = {
        checked: draft.skills.includes(slot.key),
        label: CARD_SKILL_CATEGORY_LABELS[slot.key].replace(/\n/g, " "),
        onChange: () => setDraft((prev) => ({ ...prev, skills: toggleValue(prev.skills, slot.key) })),
      };
    }
    return { checkboxes };
  }, [draft.skills]);

  const selectedCaptionModel = useMemo(
    () => new OriginalPrefabModel(SUB_EPISODE_CAPTION, { components: { 900: { mText: "选用" } } }),
    [],
  );
  const sortHeaderModel = useMemo(
    () => new OriginalPrefabModel(SUB_SORT_HEADER, { components: { 601: { mText: "种类顺序" } } }),
    [],
  );
  const dotLineModel = useMemo(() => new OriginalPrefabModel(SUB_DOT_LINE), []);

  // Authored Y-up vertical flow inside the scroll canvas.
  const band0WorldY = -210.5;
  const bandStep = 96;
  const customRows = customCharacterItems.length > 0 ? Math.ceil(customCharacterItems.length / 2) : 0;
  const customRowStep = 52;
  const customGroupHeight = customRows > 0 ? Math.max(96, customRows * customRowStep + 28) : 0;
  const afterBandsWorldY = band0WorldY - DIALOG_BAND_ORDER.length * bandStep;

  const detailHeaderWorldY = charSectionOpen
    ? afterBandsWorldY - customGroupHeight - 25
    : -79.5 - 64;

  const skillRowCount = Math.ceil(SKILL_SLOT_MAP.length / 2); // 4
  const sortHeaderWorldY = detailSectionOpen
    ? category === "mine"
      ? detailHeaderWorldY - 481 - 80
      : detailHeaderWorldY - (111 + (skillRowCount - 1) * 80 + 86)
    : detailHeaderWorldY - 64;

  const sortRow0WorldY = sortHeaderWorldY - SORT_FIRST_ROW_OFFSET;
  const sortRowCount = Math.ceil(sortOptions.length / SORT_COLS);
  const contentHeight = SCROLL_ORIGIN_Y_UP - (sortRow0WorldY - (sortRowCount - 1) * SORT_ROW_STEP - 60);

  return (
    <OriginalAuthoredDialog
      open={open}
      model={dialogModel}
      bindings={dialogBindings}
      onClose={onClose}
      frameComponentId={WINDOW_FRAME_COMPONENT_ID}
    >
      <div
        ref={setScrollEl}
        className="card-filter-scroll"
        style={{
          position: "absolute",
          left: SCROLL_LEFT,
          top: SCROLL_TOP,
          width: SCROLL_VIEW_WIDTH,
          height: SCROLL_VIEW_HEIGHT,
          zIndex: 20,
          pointerEvents: "auto",
        }}
      >
        <div style={{ position: "relative", width: SCROLL_VIEW_WIDTH, height: contentHeight }}>
          {/* Section 1: 筛选 (Header + AttributeFilter + RarityFilter directly from deckSortDialog) */}
          <div style={{ ...place(-497, 237.5), zIndex: 3 }}>
            <OriginalPrefabView model={filterHeaderModel} root={216} />
          </div>
          <div style={{ ...place(-6, -43.5), zIndex: 2 }}>
            <OriginalPrefabView model={attrModel} root={236} bindings={attrBindings} />
          </div>
          <div style={{ ...place(-6, 148.5), zIndex: 2 }}>
            <OriginalPrefabView model={rarityModel} root={131} bindings={rarityBindings} />
          </div>

          {/* Section 2: 角色筛选 (Header/Fold + AllSelect + characterFilterBandGroup + characterFilterCheckButton) */}
          <div style={{ ...place(-496, -79.5), zIndex: 4 }}>
            <OriginalPrefabView model={charHeaderModel} root={78} bindings={charHeaderBindings} />
          </div>
          {charSectionOpen && (
            <>
              <div style={{ ...place(400, -139.5), zIndex: 3 }}>
                <OriginalPrefabView model={allSelectModel} root={141} bindings={allSelectBindings} />
              </div>

              {DIALOG_BAND_ORDER.map((bandId, rowIndex) => {
                const band = BAND_META_BY_ID.get(bandId);
                if (!band) return null;
                const charIds = BAND_CHARACTER_IDS[bandId] ?? [];
                const charKeys = charIds.map((id) => `official:${id}`);
                const allBandSelected = charKeys.every((k) => draft.characters.includes(k));
                const rowWorldY = band0WorldY - rowIndex * bandStep;
                return (
                  <div key={bandId}>
                    <BandRowView
                      bandName={band.name}
                      buttonLabel="选择5人"
                      allSelected={allBandSelected}
                      worldY={rowWorldY}
                      onToggleBand={() =>
                        setDraft((prev) => ({
                          ...prev,
                          characters: allBandSelected
                            ? prev.characters.filter((k) => !charKeys.includes(k))
                            : Array.from(new Set([...prev.characters, ...charKeys])),
                        }))
                      }
                    />
                    {charIds.map((charId, colIndex) => {
                      const charKey = `official:${charId}`;
                      return (
                        <CharCheckCell
                          key={charId}
                          charId={charId}
                          checked={draft.characters.includes(charKey)}
                          worldX={-261 + colIndex * 160}
                          worldY={rowWorldY}
                          onToggle={() =>
                            setDraft((prev) => ({
                              ...prev,
                              characters: toggleValue(prev.characters, charKey),
                            }))
                          }
                        />
                      );
                    })}
                  </div>
                );
              })}

              {category === "mine" && customCharacterItems.length > 0 && (() => {
                const allKeys = customCharacterItems.map((item) => item.key);
                const bottomLineWorldY = afterBandsWorldY - customGroupHeight + 47;
                return (
                  <>
                    <BandRowView
                      bandName="自定义"
                      buttonLabel="选择全部"
                      allSelected={allCustomSelected}
                      hideDotLine
                      worldY={afterBandsWorldY}
                      onToggleBand={() =>
                        setDraft((prev) => ({
                          ...prev,
                          characters: allCustomSelected
                            ? prev.characters.filter((k) => !allKeys.includes(k))
                            : Array.from(new Set([...prev.characters, ...allKeys])),
                        }))
                      }
                    />
                    {customCharacterItems.map((item, idx) => {
                      const col = idx % 2;
                      const row = Math.floor(idx / 2);
                      const displayedLabel = truncateLabel(item.label, 14);
                      return (
                        <SingleCheckBoxView
                          key={item.key}
                          label={displayedLabel}
                          labelFontFamily={cardContentFontFamily(displayedLabel)}
                          tooltip={item.label}
                          checked={draft.characters.includes(item.key)}
                          worldX={-261 + col * 380}
                          worldY={afterBandsWorldY + 12 - row * customRowStep}
                          scale={0.82}
                          labelWidth={340}
                          onToggle={() =>
                            setDraft((prev) => ({
                              ...prev,
                              characters: toggleValue(prev.characters, item.key),
                            }))
                          }
                        />
                      );
                    })}
                    <div style={{ ...place(-489, bottomLineWorldY), zIndex: 2 }}>
                      <OriginalPrefabView model={dotLineModel} root={6} />
                    </div>
                  </>
                );
              })()}
            </>
          )}

          {/* Section 3: 限制条件 (Header/Fold + deckSortSkillFilter + mine-only 选用) */}
          <div style={{ ...place(-497, detailHeaderWorldY), zIndex: 4 }}>
            <OriginalPrefabView model={detailHeaderModel} root={237} bindings={detailHeaderBindings} />
          </div>
          {detailSectionOpen && (
            <>
              <div style={{ ...place(-83, detailHeaderWorldY - 242), zIndex: 2 }}>
                <OriginalPrefabView model={skillFilterModel} root={4} bindings={skillFilterBindings} />
              </div>
              {category === "mine" && (
                <>
                  <div style={{ ...place(-430, detailHeaderWorldY - 425), zIndex: 2 }}>
                    <OriginalPrefabView model={selectedCaptionModel} root={196} />
                  </div>
                  <SingleCheckBoxView
                    label="仅看当前选用"
                    checked={draft.selectedOnly}
                    worldX={-471}
                    worldY={detailHeaderWorldY - 481}
                    onToggle={() => setDraft((prev) => ({ ...prev, selectedOnly: !prev.selectedOnly }))}
                  />
                </>
              )}
            </>
          )}

          {/* Section 4: 排序 (Header + starUiRadioButton grid) */}
          <div style={{ ...place(-496, sortHeaderWorldY), zIndex: 4 }}>
            <OriginalPrefabView model={sortHeaderModel} root={18} />
          </div>
          <div role="radiogroup" aria-label="种类顺序">
            {sortOptions.map((sortKey, idx) => {
              const col = idx % SORT_COLS;
              const row = Math.floor(idx / SORT_COLS);
              return (
                <SortRadioCell
                  key={sortKey}
                  index={idx}
                  label={CARD_SORT_BY_LABELS[sortKey]}
                  selected={draft.sortBy === sortKey}
                  worldX={SORT_FIRST_X + col * SORT_COL_STEP}
                  worldY={sortRow0WorldY - row * SORT_ROW_STEP}
                  onSelect={() => setDraft((prev) => ({ ...prev, sortBy: sortKey }))}
                />
              );
            })}
          </div>
        </div>
      </div>
      {scrollEl && <OriginalScrollBar target={scrollEl} trackInset={5} />}
    </OriginalAuthoredDialog>
  );
}
