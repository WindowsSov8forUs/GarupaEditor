import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  CARD_SORT_BY_LABELS,
  formatCardDisplayName,
  getCardBadgeValue,
  getCardSelectionStatusText,
  hasActiveCardFilters,
  type CardCategoryFilterState,
  type CardPageCategory,
} from "../../cards/cardDisplayMeta";
import type { BrokenCustomCard, StoredCustomCard } from "../../cards/cardLibrary";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { OriginalButton, OriginalSprite } from "../OriginalUi";
import { UiPageViewport } from "../UiViewport";
import { useUiViewport } from "../useUiViewport";
import { CardThumbnail } from "./CardThumbnail";
import { useCardMediaUrl } from "./useCardMediaUrl";
import "./cardPages.css";

// Original memberlist coordinates (1334x750, center-origin Y-up -> pixel = (667+x, 375-y)):
// - Left categories: LeftTop (-667, 186), 240x88 active / 228x84 inactive at y=283.
// - White panel bg_base_r12: (82, -66), 940x528 -> pixel left=279, top=177.
// - Scroll view: 7 cols x 108x108 (0.6x of 180x180), gap 20x20, pitch 128x128, pad top=26 bottom=20 left=27, clip height=510.
// - Scrollbar: (535, -68), 8x500 -> pixel center x=1202, top=191.
// - Toolbar row center y=237 -> pixel center y=138.
const GRID_COLS = 7;
const CARD_SIZE = 108;
const GRID_GAP = 20;
const GRID_STEP = CARD_SIZE + GRID_GAP; // 128
const GRID_PAD_LEFT = 27;
const GRID_PAD_TOP = 26;
const GRID_PAD_BOTTOM = 20;
const PANEL_WIDTH = 940;
const PANEL_HEIGHT = 528;
const PANEL_OFFSET_X = 82 - PANEL_WIDTH / 2; // -388 -> 279px at 1334
const PANEL_OFFSET_Y = -(-66) - PANEL_HEIGHT / 2; // -198 -> 177px at 750
const SCROLL_VIEW_HEIGHT = 510;
const SCROLLBAR_TRACK_HEIGHT = 500;
const TOOLBAR_CY_OFFSET = -237; // pixel 138 = 375 - 237

export interface CardLibraryPageProps {
  readonly category: CardPageCategory;
  readonly onCategoryChange: (category: CardPageCategory) => void;
  readonly myCards: readonly StoredCustomCard[];
  readonly brokenCards: readonly BrokenCustomCard[];
  readonly prefs: CardSelectionPreferences;
  readonly myFilter: CardCategoryFilterState;
  readonly onMyFilterChange: (next: CardCategoryFilterState) => void;
  readonly officialFilter: CardCategoryFilterState;
  readonly onOfficialFilterChange: (next: CardCategoryFilterState) => void;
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
  sortBy: CardCategoryFilterState["sortBy"];
  left: number;
  top: number;
  onSelect: (card: StoredCustomCard) => void;
}) {
  const { manifest } = card;
  const active = manifest.variants[manifest.activeVariant]
    ?? manifest.variants.normal
    ?? manifest.variants.after_training;
  const thumbUrl = useCardMediaUrl(card.cardId, active?.squareThumb.sha256);
  const customBandUrl = useCardMediaUrl(
    manifest.band.kind === "custom" && manifest.band.emblem ? card.cardId : null,
    manifest.band.kind === "custom" ? manifest.band.emblem?.sha256 : null,
  );
  const isDisplay = prefs.displayCardId === card.cardId;
  const isLightBg = prefs.lightBackgroundCardId === card.cardId;
  const statusText = getCardSelectionStatusText(isDisplay, isLightBg);
  const displayName = formatCardDisplayName(manifest);
  const badgeValue = getCardBadgeValue(manifest.stats, sortBy);
  const ariaParts = [displayName];
  if (statusText) ariaParts.push(statusText);
  ariaParts.push(String(badgeValue));

  return (
    <button
      data-input-only=\"\"
      type="button"
      className="card-page-grid-item"
      style={{ left, top }}
      title={displayName}
      aria-label={ariaParts.join("，")}
      onClick={() => onSelect(card)}
    >
      <CardThumbnail
        artUrl={thumbUrl}
        alt=""
        rarity={manifest.rarity}
        attribute={manifest.attribute}
        band={manifest.band}
        customBandEmblemUrl={customBandUrl}
        variant={manifest.activeVariant}
        size={CARD_SIZE}
        badgeValue={badgeValue}
        statusText={statusText}
      />
    </button>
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
}: CardLibraryPageProps) {
  const viewport = useUiViewport();
  const scrollRef = useRef<HTMLDivElement>(null);
  const brokenRef = useRef<HTMLDivElement>(null);
  const [brokenHeight, setBrokenHeight] = useState(0);
  const [localScrollTop, setLocalScrollTop] = useState(category === "mine" ? myScrollTop : officialScrollTop);
  const dragStateRef = useRef<{ startY: number; startScroll: number } | null>(null);

  const activeFilter = category === "mine" ? myFilter : officialFilter;
  const setActiveFilter = category === "mine" ? onMyFilterChange : onOfficialFilterChange;
  const filteredActive = hasActiveCardFilters(activeFilter, category);
  const storedScrollTop = category === "mine" ? myScrollTop : officialScrollTop;
  const scrollResetSeq = category === "mine" ? myScrollResetSeq : officialScrollResetSeq;

  useLayoutEffect(() => {
    if (category !== "mine" || brokenCards.length === 0) {
      setBrokenHeight(0);
      return;
    }
    const el = brokenRef.current;
    if (!el) return;
    const measure = () => setBrokenHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [category, brokenCards.length]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = storedScrollTop;
    setLocalScrollTop(storedScrollTop);
  }, [category, storedScrollTop]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setLocalScrollTop(0);
  }, [scrollResetSeq]);

  const itemCount = category === "mine" ? myCards.length : 0;
  const totalRows = Math.ceil(itemCount / GRID_COLS);
  const gridContentHeight = totalRows > 0
    ? GRID_PAD_TOP + (totalRows - 1) * GRID_STEP + CARD_SIZE + GRID_PAD_BOTTOM
    : 0;
  const totalContentHeight = brokenHeight + gridContentHeight;
  const maxScrollTop = Math.max(0, totalContentHeight - SCROLL_VIEW_HEIGHT);

  const visibleRowRange = useMemo(() => {
    if (totalRows === 0) return { start: 0, end: -1 };
    const relativeTop = Math.max(0, localScrollTop - brokenHeight - GRID_PAD_TOP);
    const start = Math.max(0, Math.floor(relativeTop / GRID_STEP) - 1);
    const end = Math.min(totalRows - 1, Math.ceil((relativeTop + SCROLL_VIEW_HEIGHT) / GRID_STEP) + 1);
    return { start, end };
  }, [brokenHeight, localScrollTop, totalRows]);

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
        top: brokenHeight + GRID_PAD_TOP + row * GRID_STEP,
      };
    });
  }, [brokenHeight, category, myCards, visibleRowRange]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const next = el.scrollTop;
    setLocalScrollTop(next);
    if (category === "mine") onMyScrollTopChange(next);
    else onOfficialScrollTopChange(next);
  };

  const thumbHeight = maxScrollTop > 0
    ? Math.max(36, Math.round(SCROLLBAR_TRACK_HEIGHT * (SCROLL_VIEW_HEIGHT / totalContentHeight)))
    : SCROLLBAR_TRACK_HEIGHT;
  const thumbTop = maxScrollTop > 0
    ? Math.round((Math.min(localScrollTop, maxScrollTop) / maxScrollTop) * (SCROLLBAR_TRACK_HEIGHT - thumbHeight))
    : 0;

  const setScrollTo = (target: number) => {
    const clamped = Math.max(0, Math.min(maxScrollTop, target));
    const el = scrollRef.current;
    if (el) el.scrollTop = clamped;
    setLocalScrollTop(clamped);
    if (category === "mine") onMyScrollTopChange(clamped);
    else onOfficialScrollTopChange(clamped);
  };

  const onScrollbarPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (maxScrollTop <= 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const rect = target.getBoundingClientRect();
    const scale = rect.height / SCROLLBAR_TRACK_HEIGHT;
    const yInTrack = (event.clientY - rect.top) / scale;
    let startScroll = localScrollTop;
    if (yInTrack < thumbTop || yInTrack > thumbTop + thumbHeight) {
      const ratio = (yInTrack - thumbHeight / 2) / Math.max(1, SCROLLBAR_TRACK_HEIGHT - thumbHeight);
      startScroll = Math.max(0, Math.min(maxScrollTop, ratio * maxScrollTop));
      setScrollTo(startScroll);
    }
    dragStateRef.current = { startY: event.clientY / scale, startScroll };
  };

  const onScrollbarPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || maxScrollTop <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = rect.height / SCROLLBAR_TRACK_HEIGHT;
    const delta = event.clientY / scale - drag.startY;
    const travel = Math.max(1, SCROLLBAR_TRACK_HEIGHT - thumbHeight);
    setScrollTo(drag.startScroll + (delta / travel) * maxScrollTop);
  };

  const onScrollbarPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current) {
      dragStateRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const centerX = "var(--ui-page-window-center-x)";
  const centerY = "var(--ui-page-window-center-y)";
  const originX = `calc(${centerX} - ${viewport.width / viewport.scale / 2}px)`;
  const panelLeft = `calc(${centerX} + ${PANEL_OFFSET_X}px)`;
  const panelTop = `calc(${centerY} + ${PANEL_OFFSET_Y}px)`;
  const toolbarTop = `calc(${centerY} + ${TOOLBAR_CY_OFFSET - 24}px)`;
  const searchLeft = category === "mine" ? `calc(${centerX} + 52px)` : panelLeft;
  const searchWidth = category === "mine" ? 227 : 667;
  const searchPlaceholder = category === "mine" ? "搜索卡牌" : "搜索称号、角色、技能或编号";

  return (
    <UiPageViewport fullWindow>
      <section className="card-page-root" aria-label="卡牌库">
        <button
          data-input-only=\"\"
          type="button"
          className={`card-page-category-btn ${category === "mine" ? "is-active" : ""}`}
          style={{
            left: originX,
            top: `calc(${centerY} + ${category === "mine" ? -186 : -184}px)`,
            width: category === "mine" ? 240 : 228,
            height: category === "mine" ? 88 : 84,
          }}
          aria-pressed={category === "mine"}
          onClick={() => onCategoryChange("mine")}
        >
          <OriginalSprite
            atlas="menu"
            sprite={category === "mine" ? "bg_base_buttonlist_choice" : "bg_base_buttonlist"}
            scale={1}
            spriteType={1}
            className="card-page-category-surface"
            style={{ position: "absolute", left: 0, top: 0, width: category === "mine" ? 240 : 228, height: category === "mine" ? 88 : 84 }}
          />
          <span className="card-page-category-label">我的卡牌</span>
        </button>

        <button
          data-input-only=\"\"
          type="button"
          className={`card-page-category-btn ${category === "official" ? "is-active" : ""}`}
          style={{
            left: originX,
            top: `calc(${centerY} + ${category === "official" ? -94 : -92}px)`,
            width: category === "official" ? 240 : 228,
            height: category === "official" ? 88 : 84,
          }}
          aria-pressed={category === "official"}
          onClick={() => onCategoryChange("official")}
        >
          <OriginalSprite
            atlas="menu"
            sprite={category === "official" ? "bg_base_buttonlist_choice" : "bg_base_buttonlist"}
            scale={1}
            spriteType={1}
            className="card-page-category-surface"
            style={{ position: "absolute", left: 0, top: 0, width: category === "official" ? 240 : 228, height: category === "official" ? 88 : 84 }}
          />
          <span className="card-page-category-label">官方卡牌</span>
        </button>

        {category === "mine" && (
          <>
            <OriginalButton spriteScale={1}
              tone="gray"
              className="card-page-toolbar-btn"
              disabled={busy}
              onClick={onOpenCreateCard}
              style={{ left: `calc(${centerX} - 388px)`, top: toolbarTop, width: 124, height: 48 }}
            >
              新建卡牌
            </OriginalButton>
            <OriginalButton spriteScale={1}
              tone="gray"
              className="card-page-toolbar-btn"
              disabled={busy}
              onClick={onImportFiles}
              style={{ left: `calc(${centerX} - 254px)`, top: toolbarTop, width: 124, height: 48 }}
            >
              导入文件
            </OriginalButton>
            <OriginalButton spriteScale={1}
              tone="gray"
              className="card-page-toolbar-btn"
              disabled={busy}
              onClick={onUseLocalImage}
              style={{ left: `calc(${centerX} - 120px)`, top: toolbarTop, width: 160, height: 48 }}
            >
              使用本地图片
            </OriginalButton>
          </>
        )}

        <div
          className="card-page-search"
          style={{ left: searchLeft, top: `calc(${centerY} + ${TOOLBAR_CY_OFFSET - 22}px)`, width: searchWidth }}
        >
          <OriginalSprite
            atlas="menu"
            sprite="bg_base_r6"
            scale={1}
            spriteType={1}
            tint={{ r: 0xdc / 255, g: 0xdc / 255, b: 0xdc / 255 }}
            className="card-page-search-bg"
            style={{ position: "absolute", left: 0, top: 0, width: searchWidth, height: 44 }}
          />
          <input
            type="text"
            className="card-page-search-input"
            value={activeFilter.keyword}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            onChange={(event) => setActiveFilter({ ...activeFilter, keyword: event.target.value })}
          />
          {activeFilter.keyword && (
            <button
              data-input-only=\"\"
              type="button"
              className="card-page-search-clear"
              aria-label="清空搜索"
              onClick={() => setActiveFilter({ ...activeFilter, keyword: "" })}
            >
              ×
            </button>
          )}
        </div>

        <OriginalButton spriteScale={1}
          tone="gray"
          className="card-page-toolbar-btn"
          onClick={onOpenFilterDialog}
          style={{ left: `calc(${centerX} + 291px)`, top: toolbarTop, width: 200, height: 48 }}
        >
          {CARD_SORT_BY_LABELS[activeFilter.sortBy]}
        </OriginalButton>

        {filteredActive && (
          <div
            className="card-page-sort-badge"
            style={{ left: `calc(${centerX} + ${462 - 42}px)`, top: `calc(${centerY} + ${-261 - 14}px)` }}
          >
            <OriginalSprite
              atlas="menu"
              sprite="label_round_pink"
              scale={1}
              spriteType={1}
              style={{ position: "absolute", inset: 0, width: 84, height: 28 }}
            />
            <span className="card-page-sort-badge-text">已筛选</span>
          </div>
        )}

        <OriginalButton spriteScale={1}
          tone="gray"
          className="card-page-toolbar-btn"
          aria-label={`排序方向：${activeFilter.sortDirection === "desc" ? "降序" : "升序"}`}
          title={activeFilter.sortDirection === "desc" ? "当前降序，点击切换为升序" : "当前升序，点击切换为降序"}
          onClick={() => setActiveFilter({
            ...activeFilter,
            sortDirection: activeFilter.sortDirection === "desc" ? "asc" : "desc",
          })}
          style={{ left: `calc(${centerX} + 507px)`, top: toolbarTop, width: 48, height: 48 }}
        >
          <OriginalSprite
            atlas="menu"
            sprite="icon_sort"
            scale={1}
            spriteType={0}
            className="card-page-sort-icon"
            style={{
              width: 20,
              height: 14,
              transform: activeFilter.sortDirection === "asc" ? "scaleY(-1)" : undefined,
            }}
          />
        </OriginalButton>

        <div className="card-page-panel" style={{ left: panelLeft, top: panelTop }}>
          <OriginalSprite
            atlas="menu"
            sprite="bg_base_r12"
            scale={1}
            spriteType={1}
            className="card-page-panel-bg"
            style={{ position: "absolute", left: 0, top: 0, width: PANEL_WIDTH, height: PANEL_HEIGHT }}
          />

          <div
            ref={scrollRef}
            className="card-page-scroll-clip"
            style={{ top: 9, height: SCROLL_VIEW_HEIGHT }}
            onScroll={handleScroll}
          >
            {category === "mine" ? (
              loading && !hasAnyMyCards && brokenCards.length === 0 ? (
                <div className="card-page-empty">正在加载卡牌库……</div>
              ) : !hasAnyMyCards && brokenCards.length === 0 ? (
                <div className="card-page-empty">{"还没有保存的卡牌。\n可新建卡牌、从「官方卡牌」导入，或导入 .gccard 文件。"}</div>
              ) : (
                <div className="card-page-grid-spacer" style={{ height: Math.max(totalContentHeight, SCROLL_VIEW_HEIGHT) }}>
                  {brokenCards.length > 0 && (
                    <div ref={brokenRef} className="card-page-broken-list">
                      {brokenCards.map((item) => (
                        <div key={item.cardId} className="card-page-broken-row">
                          <div className="card-page-broken-text">
                            <span className="card-page-broken-title">无法读取的卡牌</span>
                            <span className="card-page-broken-reason">{item.reason}</span>
                          </div>
                          <OriginalButton spriteScale={1}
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
                    <div
                      className="card-page-empty"
                      style={{ top: brokenHeight, bottom: 0, height: "auto" }}
                    >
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
            ) : (
              <div className="card-page-empty">正在准备官方卡牌目录……</div>
            )}
          </div>
        </div>

        {totalContentHeight > SCROLL_VIEW_HEIGHT && (
          <div
            className="card-page-scrollbar"
            style={{ left: `calc(${centerX} + ${535 - 12}px)`, top: `calc(${centerY} + ${68 - 250}px)` }}
            onPointerDown={onScrollbarPointerDown}
            onPointerMove={onScrollbarPointerMove}
            onPointerUp={onScrollbarPointerUp}
            onPointerCancel={onScrollbarPointerUp}
          >
            <div className="card-page-scrollbar-track">
              <OriginalSprite
                atlas="menu"
                sprite="scrollbar_base"
                scale={1}
                spriteType={1}
                style={{ position: "absolute", inset: 0, width: 8, height: SCROLLBAR_TRACK_HEIGHT }}
              />
              <OriginalSprite
                atlas="menu"
                sprite="scrollbar_top"
                scale={1}
                spriteType={1}
                className="card-page-scrollbar-thumb"
                style={{ position: "absolute", left: 0, top: thumbTop, width: 8, height: thumbHeight }}
              />
            </div>
          </div>
        )}
      </section>
    </UiPageViewport>
  );
}
