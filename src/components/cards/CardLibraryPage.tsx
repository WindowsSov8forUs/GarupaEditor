import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import cardProfile from "../../data/originalCardPagesProfile.json";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import {
  CARD_SORT_BY_LABELS,
  formatCardDisplayName,
  getCardBadgeValue,
  getCardSelectionStatusText,
  hasActiveCardFilters,
  type CardPageCategory,
  type MyCardFilterState,
  type MyCardSortBy,
  type OfficialCardFilterState,
} from "../../cards/cardDisplayMeta";
import type { BrokenCustomCard, StoredCustomCard } from "../../cards/cardLibrary";
import { officialCardAssetUrls, type OfficialCardCatalogEntry } from "../../cards/officialCatalog";
import type { CardVariant } from "../../cards/manifest";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalFormInput } from "../OriginalFormParts";
import { OriginalPrefabModel, type OriginalPrefab } from "../originalPrefabModel";
import { OriginalPrefabView, type OriginalViewBindings } from "../OriginalPrefabView";
import { OriginalScrollBar } from "../OriginalScrollBar";
import { OriginalButton, OriginalSprite } from "../OriginalUi";
import { UiPageViewport } from "../UiViewport";
import { CardThumbnail } from "./CardThumbnail";
import { useCardMediaUrl } from "./useCardMediaUrl";
import { setOfficialThumbScrolling, useOfficialCardThumb } from "./useOfficialCardArt";
import "./cardPages.css";

const MEMBER_LIST_PREFAB = cardProfile.prefabs.memberList as unknown as OriginalPrefab;
const CATEGORY_CELL_PREFAB = cardProfile.prefabs.memberListCategoryCell as unknown as OriginalPrefab;
const LIST_CONTAINER_NODE_ID = 13;
const LIST_BASE = new OriginalPrefabModel(MEMBER_LIST_PREFAB);
const SUB_TOOLBAR_BUTTON = LIST_BASE.subtree(28);

// Original memberlist coordinates (1334x750, center-origin Y-up -> pixel = (667+x, 375-y)):
// - Left dotBack strip: 240 wide, flush left, full height.
// - Left categories: 240x88, pitch 95, top cell starts at y=186 (in place, no scrolling on switch).
// - White panel bg_base_r12: (82, -66), 940x528 -> left=-388, top=-198 in center-origin Y-down.
// - Scroll view: 7 cols x 108x108 (0.6x of 180x180), gap 20x20, pitch 128x128, pad top=26 bottom=20 left=27, clip height=510.
// - Toolbar row center y=238 (120x48 buttons at x=-326, -198, -70, +58; sort 200x48 at 391; dir 48x48 at 530.7).
const GRID_COLS = 7;
const CARD_SIZE = 108;
const GRID_GAP = 20;
const GRID_STEP = CARD_SIZE + GRID_GAP; // 128
const GRID_PAD_LEFT = 27;
const GRID_PAD_TOP = 30.6;
const GRID_PAD_BOTTOM = 20;
const PANEL_WIDTH = 940;
const PANEL_HEIGHT = 528;
const PANEL_OFFSET_X = 82 - PANEL_WIDTH / 2; // -388
const PANEL_OFFSET_Y = -(-66) - PANEL_HEIGHT / 2; // -198
const SCROLL_VIEW_HEIGHT = 510;
const CATEGORY_TOP_Y = -186; // CSS top offset from screen center
const CATEGORY_PITCH = 95;
const TOOLBAR_BTN_CY = -238; // CSS center y offset from screen center
const TOOLBAR_FIRST_CX = -326;
const TOOLBAR_BTN_STEP = 128;

const WHITE_TEXT = { r: 1, g: 1, b: 1, a: 1 };
const DARK_TEXT = { r: 80 / 255, g: 80 / 255, b: 80 / 255, a: 1 };

const LIST_OMIT_IDS = new Set<number>([
  142, // EmptyMessage label (rendered dynamically inside scroll box)
  127, 128, // static prefab scrollbar (live OriginalScrollBar mounted over scroll view)
]);

export interface CardLibraryPageProps {
  readonly category: CardPageCategory;
  readonly onCategoryChange: (category: CardPageCategory) => void;
  readonly myCards: readonly StoredCustomCard[];
  readonly brokenCards: readonly BrokenCustomCard[];
  readonly prefs: CardSelectionPreferences;
  readonly myFilter: MyCardFilterState;
  readonly onMyFilterChange: (next: MyCardFilterState) => void;
  readonly officialFilter: OfficialCardFilterState;
  readonly onOfficialFilterChange: (next: OfficialCardFilterState) => void;
  readonly myScrollTop: number;
  readonly onMyScrollTopChange: (next: number) => void;
  readonly officialScrollTop: number;
  readonly onOfficialScrollTopChange: (next: number) => void;
  readonly myScrollResetSeq: number;
  readonly officialScrollResetSeq: number;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly hasAnyMyCards: boolean;
  readonly onOpenCreateCard: () => void;
  readonly onImportFiles: () => void;
  readonly onUseLocalImage: () => void;
  readonly onOpenFilterDialog?: () => void;
  readonly onSelectMyCard: (card: StoredCustomCard) => void;
  readonly onDeleteBrokenCard: (cardId: string) => void;
  readonly officialCards: readonly OfficialCardCatalogEntry[];
  readonly officialAvailable: boolean;
  readonly officialLoading: boolean;
  readonly officialRefreshing: boolean;
  readonly officialStaleBanner: string | null;
  readonly officialCatalogError: string | null;
  readonly includeLimitBreak: boolean;
  readonly onRetryOfficialCatalog: () => void;
  readonly onSelectOfficialCard: (entry: OfficialCardCatalogEntry) => void;
}

function MyCardGridCell({
  card,
  prefs,
  sortBy,
  left,
  top,
  onSelect,
}: {
  card: StoredCustomCard;
  prefs: CardSelectionPreferences;
  sortBy: MyCardSortBy;
  left: number;
  top: number;
  onSelect: (card: StoredCustomCard) => void;
}) {
  const { manifest } = card;
  const active = manifest.variants[manifest.activeVariant]
    ?? manifest.variants.normal
    ?? manifest.variants.after_training;
  const thumbUrl = useCardMediaUrl(card.cardId, active?.squareThumb.sha256);
  const customBandEmblemUrl = useCardMediaUrl(
    manifest.band.kind === "custom" && manifest.band.emblem ? card.cardId : null,
    manifest.band.kind === "custom" ? manifest.band.emblem?.sha256 : null,
  );
  const displayName = formatCardDisplayName(manifest);
  const badgeValue = getCardBadgeValue(manifest.stats, sortBy);
  const statusText = getCardSelectionStatusText(
    prefs.displayCardId === card.cardId,
    prefs.lightBackgroundCardId === card.cardId,
  );
  return (
    <button
      data-input-only=""
      type="button"
      className="card-page-grid-item"
      style={{ left, top }}
      title={displayName}
      aria-label={`${displayName}，${badgeValue}${statusText ? `，${statusText}` : ""}`}
      onClick={() => onSelect(card)}
    >
      <CardThumbnail
        artUrl={thumbUrl}
        alt=""
        rarity={manifest.rarity}
        attribute={manifest.attribute}
        band={manifest.band}
        customBandEmblemUrl={customBandEmblemUrl}
        variant={manifest.activeVariant}
        size={CARD_SIZE}
        badgeValue={badgeValue}
        statusText={statusText}
      />
    </button>
  );
}

function OfficialCardGridCell({
  entry,
  includeLimitBreak,
  sortBy,
  scrolling,
  left,
  top,
  onSelect,
}: {
  entry: OfficialCardCatalogEntry;
  includeLimitBreak: boolean;
  sortBy: OfficialCardFilterState["sortBy"];
  scrolling: boolean;
  left: number;
  top: number;
  onSelect: (entry: OfficialCardCatalogEntry) => void;
}) {
  const defaultVariant: CardVariant = entry.expectedVariants.includes("after_training") ? "after_training" : "normal";
  const candidateThumbUrl = officialCardAssetUrls(entry, defaultVariant).squareThumb[0] ?? null;
  const thumbUrl = useOfficialCardThumb(candidateThumbUrl, scrolling);
  const displayName = formatCardDisplayName(
    { title: entry.title, character: { kind: "official", characterId: entry.characterId } },
    { [entry.characterId]: entry.characterName },
  );
  const stats = includeLimitBreak ? entry.statsWithFullLimitBreak : entry.statsWithoutLimitBreak;
  const badgeValue = getCardBadgeValue(stats, sortBy);
  return (
    <button
      data-input-only=""
      type="button"
      className="card-page-grid-item"
      style={{ left, top }}
      title={`${displayName} (#${entry.situationId})`}
      aria-label={`${displayName}，#${entry.situationId}，${badgeValue}`}
      onClick={() => onSelect(entry)}
    >
      <CardThumbnail
        artUrl={thumbUrl}
        alt=""
        rarity={entry.rarity}
        attribute={entry.attribute}
        band={{ kind: "official", bandId: entry.bandId }}
        variant={defaultVariant}
        size={CARD_SIZE}
        badgeValue={badgeValue}
      />
    </button>
  );
}

function CategoryCellButton({
  label,
  active,
  top,
  onClick,
}: {
  label: string;
  active: boolean;
  top: string;
  onClick: () => void;
}) {
  const cellModel = useMemo(
    () =>
      new OriginalPrefabModel(CATEGORY_CELL_PREFAB, {
        components: {
          12: { mSpriteName: active ? "bg_base_buttonlist_choice" : "bg_base_buttonlist" },
          15: { mText: label, mColor: active ? WHITE_TEXT : DARK_TEXT },
        },
      }),
    [active, label],
  );
  const cellBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        10: { action: onClick, label },
      },
    }),
    [label, onClick],
  );
  return (
    <div
      className="card-page-category-cell"
      data-active={active ? "true" : "false"}
      style={{ position: "absolute", left: 0, top, width: 240, height: 88, pointerEvents: "auto" }}
    >
      <OriginalPrefabView model={cellModel} root={4} bindings={cellBindings} />
    </div>
  );
}

function ToolbarPrefabButton({
  label,
  active = false,
  disabled = false,
  left,
  top,
  onClick,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  left: number;
  top: number;
  onClick: () => void;
}) {
  const btnModel = useMemo(
    () =>
      new OriginalPrefabModel(SUB_TOOLBAR_BUTTON, {
        components: {
          169: { mSpriteName: active ? "button_pink" : "button_gray" },
          147: { mText: label, mColor: active ? WHITE_TEXT : DARK_TEXT },
        },
      }),
    [active, label],
  );
  const btnBindings = useMemo<OriginalViewBindings>(
    () => ({
      buttons: {
        164: { action: !disabled ? onClick : undefined, disabled, label },
      },
    }),
    [disabled, label, onClick],
  );
  return (
    <div
      className="original-prefab-origin"
      style={{ left, top, zIndex: 25, pointerEvents: "auto" }}
    >
      <OriginalPrefabView model={btnModel} root={28} bindings={btnBindings} />
    </div>
  );
}

export function CardLibraryPage({
  category,
  onCategoryChange,
  myCards,
  brokenCards,
  prefs,
  myFilter,
  onMyFilterChange,
  officialFilter,
  onOfficialFilterChange,
  myScrollTop,
  onMyScrollTopChange,
  officialScrollTop,
  onOfficialScrollTopChange,
  myScrollResetSeq,
  officialScrollResetSeq,
  loading,
  busy,
  hasAnyMyCards,
  onOpenCreateCard,
  onImportFiles,
  onUseLocalImage,
  onOpenFilterDialog,
  onSelectMyCard,
  onDeleteBrokenCard,
  officialCards,
  officialAvailable,
  officialLoading,
  officialRefreshing,
  officialStaleBanner,
  officialCatalogError,
  includeLimitBreak,
  onRetryOfficialCatalog,
  onSelectOfficialCard,
}: CardLibraryPageProps) {
  const manager = useApplicationResourceManager();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [clipHeight, setClipHeight] = useState(SCROLL_VIEW_HEIGHT);
  const [statusStripHeight, setStatusStripHeight] = useState(0);
  const [brokenHeight, setBrokenHeight] = useState(0);
  const [thumbScrolling, setThumbScrolling] = useState(false);
  const [localScrollTop, setLocalScrollTop] = useState(category === "mine" ? myScrollTop : officialScrollTop);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const scrollIdleTimerRef = useRef<number | null>(null);
  const statusStripRef = useRef<HTMLDivElement>(null);
  const brokenRef = useRef<HTMLDivElement>(null);

  const dotBackUrl = useMemo(() => {
    const resolved = manager.resolveBuiltinSlotUrl("ui.card-pages.dot-back");
    return resolved.status === "accepted" ? resolved.value : null;
  }, [manager]);

  useEffect(() => () => {
    if (scrollIdleTimerRef.current !== null) {
      window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = null;
    }
    setOfficialThumbScrolling(false);
  }, []);

  const activeFilter = category === "mine" ? myFilter : officialFilter;
  const filteredActive = hasActiveCardFilters(activeFilter, category);
  const hasKeyword = activeFilter.keyword.trim().length > 0;
  const storedScrollTop = category === "mine" ? myScrollTop : officialScrollTop;
  const showOfficialStrip = category === "official" && officialAvailable && (officialRefreshing || Boolean(officialStaleBanner));

  useLayoutEffect(() => {
    if (!showOfficialStrip || !statusStripRef.current) {
      setStatusStripHeight(0);
      return;
    }
    const el = statusStripRef.current;
    const measure = () => setStatusStripHeight(el.offsetHeight);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [showOfficialStrip, officialRefreshing, officialStaleBanner]);

  useLayoutEffect(() => {
    if (!scrollEl) return;
    const measure = () => setClipHeight(scrollEl.clientHeight || SCROLL_VIEW_HEIGHT);
    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
    measure();
    return () => ro.disconnect();
  }, [scrollEl]);

  useLayoutEffect(() => {
    if (category !== "mine" || brokenCards.length === 0) {
      setBrokenHeight(0);
      return;
    }
    const el = brokenRef.current;
    if (!el) return;
    const measure = () => setBrokenHeight(el.offsetHeight);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [category, brokenCards.length]);

  useLayoutEffect(() => {
    if (!scrollEl) return;
    scrollEl.scrollTop = storedScrollTop;
    setLocalScrollTop(storedScrollTop);
  }, [category, scrollEl, storedScrollTop]);

  useEffect(() => {
    if (category !== "official") {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      setThumbScrolling(false);
      setOfficialThumbScrolling(false);
    }
  }, [category]);

  const lastMyResetSeqRef = useRef(myScrollResetSeq);
  const lastOfficialResetSeqRef = useRef(officialScrollResetSeq);
  useLayoutEffect(() => {
    if (!scrollEl) return;
    if (category === "mine") {
      if (myScrollResetSeq === lastMyResetSeqRef.current) return;
      lastMyResetSeqRef.current = myScrollResetSeq;
      scrollEl.scrollTop = 0;
      setLocalScrollTop(0);
    } else {
      if (officialScrollResetSeq === lastOfficialResetSeqRef.current) return;
      lastOfficialResetSeqRef.current = officialScrollResetSeq;
      scrollEl.scrollTop = 0;
      setLocalScrollTop(0);
    }
  }, [category, myScrollResetSeq, officialScrollResetSeq, scrollEl]);

  const itemCount = category === "mine" ? myCards.length : (officialAvailable ? officialCards.length : 0);
  const totalRows = Math.ceil(itemCount / GRID_COLS);
  const gridContentHeight = totalRows > 0
    ? GRID_PAD_TOP + (totalRows - 1) * GRID_STEP + CARD_SIZE + GRID_PAD_BOTTOM
    : 0;
  const effectiveBrokenHeight = category === "mine" ? brokenHeight : 0;
  const totalContentHeight = effectiveBrokenHeight + gridContentHeight;

  const visibleRowRange = useMemo(() => {
    if (totalRows === 0) return { start: 0, end: -1 };
    const relativeTop = Math.max(0, localScrollTop - effectiveBrokenHeight - GRID_PAD_TOP);
    const start = Math.max(0, Math.floor(relativeTop / GRID_STEP) - 1);
    const end = Math.min(totalRows - 1, Math.ceil((relativeTop + clipHeight) / GRID_STEP) + 1);
    return { start, end };
  }, [clipHeight, effectiveBrokenHeight, localScrollTop, totalRows]);

  const visibleMyItems = useMemo(() => {
    if (category !== "mine" || visibleRowRange.end < visibleRowRange.start) return [];
    const startIdx = visibleRowRange.start * GRID_COLS;
    const endIdx = Math.min(myCards.length, (visibleRowRange.end + 1) * GRID_COLS);
    return myCards.slice(startIdx, endIdx).map((card, offset) => {
      const idx = startIdx + offset;
      const row = Math.floor(idx / GRID_COLS);
      const col = idx % GRID_COLS;
      return {
        card,
        left: GRID_PAD_LEFT + col * GRID_STEP,
        top: effectiveBrokenHeight + GRID_PAD_TOP + row * GRID_STEP,
      };
    });
  }, [effectiveBrokenHeight, category, myCards, visibleRowRange]);

  const visibleOfficialItems = useMemo(() => {
    if (category !== "official" || !officialAvailable || visibleRowRange.end < visibleRowRange.start) return [];
    const startIdx = visibleRowRange.start * GRID_COLS;
    const endIdx = Math.min(officialCards.length, (visibleRowRange.end + 1) * GRID_COLS);
    return officialCards.slice(startIdx, endIdx).map((entry, offset) => {
      const idx = startIdx + offset;
      const row = Math.floor(idx / GRID_COLS);
      const col = idx % GRID_COLS;
      return {
        entry,
        left: GRID_PAD_LEFT + col * GRID_STEP,
        top: GRID_PAD_TOP + row * GRID_STEP,
      };
    });
  }, [category, officialAvailable, officialCards, visibleRowRange]);

  const handleScroll = () => {
    if (!scrollEl) return;
    const next = scrollEl.scrollTop;
    setLocalScrollTop(next);
    if (category === "mine") {
      onMyScrollTopChange(next);
      return;
    }
    onOfficialScrollTopChange(next);
    setOfficialThumbScrolling(true);
    setThumbScrolling((prev) => (prev ? prev : true));
    if (scrollIdleTimerRef.current !== null) window.clearTimeout(scrollIdleTimerRef.current);
    scrollIdleTimerRef.current = window.setTimeout(() => {
      scrollIdleTimerRef.current = null;
      setThumbScrolling(false);
      setOfficialThumbScrolling(false);
    }, 180);
  };

  const applyKeyword = (keyword: string) => {
    if (category === "mine") onMyFilterChange({ ...myFilter, keyword });
    else onOfficialFilterChange({ ...officialFilter, keyword });
  };

  const openSearchDialog = () => {
    setSearchDraft(activeFilter.keyword);
    setSearchOpen(true);
  };

  const confirmSearch = () => {
    applyKeyword(searchDraft.trim());
    setSearchOpen(false);
  };

  const toggleSortDirection = () => {
    if (category === "mine") {
      onMyFilterChange({ ...myFilter, sortDirection: myFilter.sortDirection === "desc" ? "asc" : "desc" });
    } else {
      onOfficialFilterChange({ ...officialFilter, sortDirection: officialFilter.sortDirection === "desc" ? "asc" : "desc" });
    }
  };

  const listModel = useMemo(() => {
    const isAsc = activeFilter.sortDirection === "asc";
    return new OriginalPrefabModel(MEMBER_LIST_PREFAB, {
      nodes: {
        28: { active: false }, // WaitingRoomLabelButton (instantiated uniformly for toolbar buttons)
        42: { active: false }, // SkillPracticeFilter
        45: { active: false }, // SpecialTrainingFilter
        7: { active: filteredActive }, // SortState ("已筛选")
        6: { active: false }, // static ScrollBar
        18: { active: false }, // static EmptyMessage
        50: { scaleY: isAsc ? -1 : 1 }, // sort triangle flipped when ascending
      },
      components: {
        167: { mText: CARD_SORT_BY_LABELS[activeFilter.sortBy] },
        137: { mText: "已筛选" },
      },
    });
  }, [activeFilter.sortBy, activeFilter.sortDirection, filteredActive]);

  const listActionsRef = useRef({ openSearchDialog, toggleSortDirection });
  listActionsRef.current = { openSearchDialog, toggleSortDirection };

  const listBindings = useMemo<OriginalViewBindings>(() => ({
    omit: LIST_OMIT_IDS,
    buttons: {
      146: {
        action: onOpenFilterDialog,
        disabled: !onOpenFilterDialog,
        label: `${CARD_SORT_BY_LABELS[activeFilter.sortBy]}${filteredActive ? "（已筛选）" : ""}`,
      },
      170: {
        action: () => listActionsRef.current.toggleSortDirection(),
        label: activeFilter.sortDirection === "asc" ? "当前升序，点击切换降序" : "当前降序，点击切换升序",
      },
    },
  }), [activeFilter.sortBy, activeFilter.sortDirection, busy, category, filteredActive, onOpenCreateCard, onOpenFilterDialog]);

  const scrollTopOffset = showOfficialStrip ? 9 + statusStripHeight : 9;
  const scrollHeightPx = Math.max(120, SCROLL_VIEW_HEIGHT - statusStripHeight);
  const searchPlaceholder = category === "mine" ? "输入称号、角色或技能" : "输入称号、角色、技能或编号";
  const pageCenterY = `var(--ui-page-window-center-y)`;

  return (
    <UiPageViewport fullWindow>
      <section className="card-page-root" aria-label="卡牌库" data-card-list-prefab="memberlist" style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
        {/* Left full-height dotBack strip + fixed non-scrolling categories */}
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: 240,
            height: "100%",
            backgroundImage: dotBackUrl ? `url(${JSON.stringify(dotBackUrl)})` : undefined,
            backgroundRepeat: "repeat",
            backgroundSize: "16px 16px",
            zIndex: 1,
            pointerEvents: "none",
          }}
        >
          <CategoryCellButton
            label="我的卡牌"
            active={category === "mine"}
            top={`calc(${pageCenterY} + ${CATEGORY_TOP_Y}px)`}
            onClick={() => onCategoryChange("mine")}
          />
          <CategoryCellButton
            label="官方卡牌"
            active={category === "official"}
            top={`calc(${pageCenterY} + ${CATEGORY_TOP_Y + CATEGORY_PITCH}px)`}
            onClick={() => onCategoryChange("official")}
          />
        </div>

        {/* Authored memberlist container centered in design coordinates */}
        <div
          className="original-prefab-origin"
          style={{
            left: "var(--ui-page-window-center-x)",
            top: "var(--ui-page-window-center-y)",
            zIndex: 2,
            pointerEvents: "auto",
          }}
        >
          <OriginalPrefabView model={listModel} root={LIST_CONTAINER_NODE_ID} bindings={listBindings} />

          {/* Toolbar buttons instantiated uniformly from WaitingRoomLabelButton (120x48, pitch 128) */}
          {category === "mine" ? (
            <>
              <ToolbarPrefabButton
                label="新建卡牌"
                disabled={busy}
                left={TOOLBAR_FIRST_CX}
                top={TOOLBAR_BTN_CY}
                onClick={onOpenCreateCard}
              />
              <ToolbarPrefabButton
                label="导入文件"
                disabled={busy}
                left={TOOLBAR_FIRST_CX + TOOLBAR_BTN_STEP}
                top={TOOLBAR_BTN_CY}
                onClick={onImportFiles}
              />
              <ToolbarPrefabButton
                label="本地图片"
                disabled={busy}
                left={TOOLBAR_FIRST_CX + TOOLBAR_BTN_STEP * 2}
                top={TOOLBAR_BTN_CY}
                onClick={onUseLocalImage}
              />
              <ToolbarPrefabButton
                label="搜索"
                active={hasKeyword}
                left={TOOLBAR_FIRST_CX + TOOLBAR_BTN_STEP * 3}
                top={TOOLBAR_BTN_CY}
                onClick={openSearchDialog}
              />
            </>
          ) : (
            <ToolbarPrefabButton
              label="搜索"
              active={hasKeyword}
              left={TOOLBAR_FIRST_CX}
              top={TOOLBAR_BTN_CY}
              onClick={openSearchDialog}
            />
          )}

          {/* Active search indicator badge matching SortState ("已筛选") */}
          {hasKeyword && (
            <div
              style={{
                position: "absolute",
                left: (category === "mine" ? TOOLBAR_FIRST_CX + TOOLBAR_BTN_STEP * 3 : TOOLBAR_FIRST_CX) + 34 - 32,
                top: TOOLBAR_BTN_CY - 23 - 11,
                width: 64,
                height: 22,
                zIndex: 66,
                pointerEvents: "none",
              }}
            >
              <OriginalSprite
                atlas="menu"
                sprite="label_round_pink"
                scale={0.5}
                spriteType={1}
                style={{ position: "absolute", left: 0, top: 0, width: 64, height: 22 }}
              />
              <span
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                  color: "#ffffff",
                  fontWeight: 700,
                }}
              >
                搜索中
              </span>
            </div>
          )}

          {/* 940x528 scroll panel matching memberlist bg_base_r12 */}
          <div
            style={{
              position: "absolute",
              left: PANEL_OFFSET_X,
              top: PANEL_OFFSET_Y,
              width: PANEL_WIDTH,
              height: PANEL_HEIGHT,
              zIndex: 22,
              pointerEvents: "auto",
            }}
          >
            {showOfficialStrip && (
              <div ref={statusStripRef} className="card-page-status-strip">
                <span>{officialRefreshing ? "正在更新官方卡牌目录……" : officialStaleBanner}</span>
              </div>
            )}

            <div
              ref={setScrollEl}
              className="card-page-scroll-clip"
              style={{ top: scrollTopOffset, height: scrollHeightPx }}
              onScroll={handleScroll}
            >
              {category === "mine" ? (
                loading && !hasAnyMyCards && brokenCards.length === 0 ? (
                  <div className="card-page-empty">正在加载卡牌库……</div>
                ) : !hasAnyMyCards && brokenCards.length === 0 ? (
                  <div className="card-page-empty">{"还没有保存的卡牌。\n可新建卡牌、从「官方卡牌」导入，或导入 .gccard 文件。"}</div>
                ) : (
                  <div className="card-page-grid-spacer" style={{ height: Math.max(totalContentHeight, clipHeight) }}>
                    {brokenCards.length > 0 && (
                      <div ref={brokenRef} className="card-page-broken-list">
                        {brokenCards.map((item) => (
                          <div key={item.cardId} className="card-page-broken-row">
                            <div className="card-page-broken-text">
                              <span className="card-page-broken-title">无法读取的卡牌</span>
                              <span className="card-page-broken-reason">{item.reason}</span>
                            </div>
                            <OriginalButton
                              spriteScale={1}
                              tone="gray"
                              className="card-page-broken-del"
                              disabled={busy}
                              onClick={() => onDeleteBrokenCard(item.cardId)}
                            >
                              删除
                            </OriginalButton>
                          </div>
                        ))}
                      </div>
                    )}
                    {myCards.length === 0 ? (
                      <div className="card-page-empty" style={{ top: brokenHeight, bottom: 0, height: "auto" }}>
                        未找到匹配的卡牌，可尝试更换关键词或筛选条件。
                      </div>
                    ) : (
                      visibleMyItems.map(({ card, left, top }) => (
                        <MyCardGridCell
                          key={card.cardId}
                          card={card}
                          prefs={prefs}
                          sortBy={myFilter.sortBy}
                          left={left}
                          top={top}
                          onSelect={onSelectMyCard}
                        />
                      ))
                    )}
                  </div>
                )
              ) : !officialAvailable ? (
                <div className="card-page-empty">网页版暂不支持导入官方卡牌，请使用桌面版。</div>
              ) : officialLoading && officialCards.length === 0 ? (
                <div className="card-page-empty">正在加载官方卡牌目录……</div>
              ) : officialCatalogError && officialCards.length === 0 ? (
                <div className="card-page-empty">
                  <span>{officialCatalogError}</span>
                  <OriginalButton spriteScale={1} tone="pink" style={{ width: 140, height: 48, fontSize: 20 }} onClick={onRetryOfficialCatalog}>
                    重试
                  </OriginalButton>
                </div>
              ) : officialCards.length === 0 ? (
                <div className="card-page-empty">未找到匹配的卡牌，可尝试更换关键词或筛选条件。</div>
              ) : (
                <div className="card-page-grid-spacer" style={{ height: Math.max(totalContentHeight, clipHeight) }}>
                  {visibleOfficialItems.map(({ entry, left, top }) => (
                    <OfficialCardGridCell
                      key={entry.situationId}
                      entry={entry}
                      includeLimitBreak={includeLimitBreak}
                      sortBy={officialFilter.sortBy}
                      scrolling={thumbScrolling}
                      left={left}
                      top={top}
                      onSelect={onSelectOfficialCard}
                    />
                  ))}
                </div>
              )}
            </div>
            {scrollEl && <OriginalScrollBar target={scrollEl} trackInset={5} />}
          </div>
        </div>

        {/* Search dialog rendered outside UiPageViewport scaling */}
        {createPortal(
          <OriginalChoiceDialog
            open={searchOpen}
            title="搜索卡牌"
            onClose={() => setSearchOpen(false)}
            choices={[
              { label: "清空", tone: "gray", disabled: !searchDraft.trim() && !activeFilter.keyword, action: () => { applyKeyword(""); setSearchDraft(""); setSearchOpen(false); } },
              { label: "取消", tone: "gray", action: () => setSearchOpen(false) },
              { label: "确定", tone: "pink", action: confirmSearch },
            ]}
          >
            <div style={{ padding: "26px 8px 0", display: "flex", justifyContent: "center" }}>
              <OriginalFormInput
                aria-label="搜索关键词"
                value={searchDraft}
                placeholder={searchPlaceholder}
                autoFocus
                className="card-page-search-input"
                style={{ width: "100%" }}
                onChange={(event) => setSearchDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    confirmSearch();
                  }
                }}
              />
            </div>
          </OriginalChoiceDialog>,
          document.body,
        )}
      </section>
    </UiPageViewport>
  );
}
