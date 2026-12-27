import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { OriginalFormInput } from "../OriginalFormParts";
import { OriginalScrollBar } from "../OriginalScrollBar";
import { OriginalButton, OriginalSprite } from "../OriginalUi";
import { UiPageViewport } from "../UiViewport";
import { useUiViewport } from "../useUiViewport";
import { CardThumbnail } from "./CardThumbnail";
import { useCardMediaUrl } from "./useCardMediaUrl";
import { setOfficialThumbScrolling, useOfficialCardThumb } from "./useOfficialCardArt";
import "./cardPages.css";

// Original memberlist coordinates (1334x750, center-origin Y-up -> pixel = (667+x, 375-y)):
// - Left categories: LeftTop (-667, 186), 240x88 active / 228x84 inactive at y=283.
// - White panel bg_base_r12: (82, -66), 940x528 -> pixel left=279, top=177.
// - Scroll view: 7 cols x 108x108 (0.6x of 180x180), gap 20x20, pitch 128x128, pad top=26 bottom=20 left=27, clip height=510.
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
const TOOLBAR_CY_OFFSET = -237; // pixel 138 = 375 - 237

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
  const viewport = useUiViewport();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const statusStripRef = useRef<HTMLDivElement>(null);
  const brokenRef = useRef<HTMLDivElement>(null);
  const [statusStripHeight, setStatusStripHeight] = useState(0);
  const [brokenHeight, setBrokenHeight] = useState(0);
  const [clipHeight, setClipHeight] = useState(SCROLL_VIEW_HEIGHT);
  const [localScrollTop, setLocalScrollTop] = useState(category === "mine" ? myScrollTop : officialScrollTop);
  const [thumbScrolling, setThumbScrolling] = useState(false);
  const scrollIdleTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (scrollIdleTimerRef.current !== null) {
      window.clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = null;
    }
    setOfficialThumbScrolling(false);
  }, []);

  const activeFilter = category === "mine" ? myFilter : officialFilter;
  const filteredActive = hasActiveCardFilters(activeFilter, category);
  const storedScrollTop = category === "mine" ? myScrollTop : officialScrollTop;
  const showOfficialStrip = category === "official" && officialAvailable && (officialRefreshing || Boolean(officialStaleBanner));

  useLayoutEffect(() => {
    if (!showOfficialStrip) {
      setStatusStripHeight(0);
      return;
    }
    const el = statusStripRef.current;
    if (!el) return;
    const measure = () => setStatusStripHeight(el.offsetHeight + 10);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showOfficialStrip, officialRefreshing, officialStaleBanner]);

  useLayoutEffect(() => {
    if (!scrollEl) return;
    const measure = () => setClipHeight(scrollEl.clientHeight || SCROLL_VIEW_HEIGHT);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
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
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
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

  useEffect(() => {
    if (!scrollEl) return;
    if (category === "mine") {
      if (myScrollResetSeq !== lastMyResetSeqRef.current) {
        lastMyResetSeqRef.current = myScrollResetSeq;
        scrollEl.scrollTop = 0;
        setLocalScrollTop(0);
      }
    } else if (officialScrollResetSeq !== lastOfficialResetSeqRef.current) {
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

  const setKeyword = (keyword: string) => {
    if (category === "mine") onMyFilterChange({ ...myFilter, keyword });
    else onOfficialFilterChange({ ...officialFilter, keyword });
  };

  const toggleSortDirection = () => {
    if (category === "mine") {
      onMyFilterChange({ ...myFilter, sortDirection: myFilter.sortDirection === "desc" ? "asc" : "desc" });
    } else {
      onOfficialFilterChange({ ...officialFilter, sortDirection: officialFilter.sortDirection === "desc" ? "asc" : "desc" });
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
  const scrollTopOffset = showOfficialStrip ? 9 + statusStripHeight : 9;
  const scrollHeightPx = Math.max(120, SCROLL_VIEW_HEIGHT - statusStripHeight);

  return (
    <UiPageViewport fullWindow>
      <section className="card-page-root" aria-label="卡牌库">
        <button
          data-input-only=""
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
          data-input-only=""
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
          style={{ left: searchLeft, top: `calc(${centerY} + ${TOOLBAR_CY_OFFSET - 20}px)`, width: searchWidth }}
        >
          <OriginalFormInput
            className="card-page-search-input"
            value={activeFilter.keyword}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            onChange={(event) => setKeyword(event.target.value)}
          />
          {activeFilter.keyword && (
            <button
              data-input-only=""
              type="button"
              className="card-page-search-clear"
              aria-label="清空搜索"
              onClick={() => setKeyword("")}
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
          onClick={toggleSortDirection}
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
          {scrollEl && <OriginalScrollBar target={scrollEl} />}
        </div>
      </section>
    </UiPageViewport>
  );
}
