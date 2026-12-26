import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CARD_ATTRIBUTE_LABELS,
  CARD_SKILL_CATEGORY_LABELS,
  OFFICIAL_BAND_METAS,
  formatCardDisplayName,
  getCardSkillCategories,
  type CardSkillCategory,
} from "../../cards/cardDisplayMeta";
import { saveCustomCard, type CustomCardListResult } from "../../cards/cardLibrary";
import { generateCardId, type CardAttribute, type CardRarity, type CardVariant } from "../../cards/manifest";
import {
  buildOfficialCardCatalog,
  fetchOfficialCardVariantImages,
  officialCardAssetUrls,
  type OfficialCardCatalogEntry,
  type OfficialCardVariantImages,
} from "../../cards/officialCatalog";
import {
  OFFICIAL_CARD_SORT_LABELS,
  buildManifestFromOfficialEntry,
  sortOfficialCardEntries,
  type OfficialCardSortKey,
} from "../../cards/officialImport";
import { formatCustomCardError } from "../../cards/errors";
import type { CardSelectionPreferences } from "../../app/editorSettingsSnapshot";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import { ensureOfficialMusicLibrary, getCachedOfficialMasters } from "../../services/officialMusicLibrary";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import { OriginalFormInput } from "../OriginalFormParts";
import { originalLoading } from "../originalLoadingState";
import { OriginalScrollPopupList, type OriginalScrollPopupOption } from "../OriginalScrollPopupList";
import { OriginalButton } from "../OriginalUi";
import { StandardModal } from "../StandardModal";
import { CardConflictDialog, type CardConflictResolution } from "./CardConflictDialog";
import { CardThumbnail } from "./CardThumbnail";
import "./cards.css";

const PAGE_SIZE = 60;

const RARITY_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部稀有度" },
  ...[5, 4, 3, 2, 1].map((r) => ({ key: String(r), label: `★${r}` })),
];
const ATTRIBUTE_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部属性" },
  ...(["powerful", "cool", "pure", "happy"] as const).map((a) => ({ key: a, label: CARD_ATTRIBUTE_LABELS[a] })),
];
const BAND_OPTIONS: readonly OriginalScrollPopupOption[] = [
  { key: "", label: "全部乐队" },
  ...OFFICIAL_BAND_METAS.map((b) => ({ key: String(b.bandId), label: b.name })),
];
const SKILL_OPTIONS: readonly OriginalScrollPopupOption[] = Object.entries(CARD_SKILL_CATEGORY_LABELS).map(([k, v]) => ({ key: k, label: v }));
const SORT_OPTIONS: readonly OriginalScrollPopupOption[] = Object.entries(OFFICIAL_CARD_SORT_LABELS).map(([k, v]) => ({ key: k, label: v }));

export interface OfficialCardImportModalProps {
  readonly open: boolean;
  readonly prefs: CardSelectionPreferences;
  readonly onClose: () => void;
  readonly onBeforeImportCheck: () => Promise<CustomCardListResult | null>;
  readonly onLibraryChanged: (nextPrefs: CardSelectionPreferences, notice: { tone: "info" | "error"; message: string }) => void;
}

export function OfficialCardImportModal({
  open,
  prefs,
  onClose,
  onBeforeImportCheck,
  onLibraryChanged,
}: OfficialCardImportModalProps) {
  const manager = useApplicationResourceManager();
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [staleBanner, setStaleBanner] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [entries, setEntries] = useState<readonly OfficialCardCatalogEntry[]>([]);

  const [keyword, setKeyword] = useState("");
  const [rarity, setRarity] = useState<CardRarity | "">("");
  const [attribute, setAttribute] = useState<CardAttribute | "">("");
  const [bandId, setBandId] = useState<number | "">("");
  const [characterId, setCharacterId] = useState<number | "">("");
  const [skillCategory, setSkillCategory] = useState<CardSkillCategory | "all">("all");
  const [sortKey, setSortKey] = useState<OfficialCardSortKey>("releaseOrder");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [includeFullLimitBreak, setIncludeFullLimitBreak] = useState(false);
  const [selectedSituationId, setSelectedSituationId] = useState<number | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const [downloading, setDownloading] = useState<{ done: number; total: number; saving?: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const importSessionRef = useRef(0);
  const savingRef = useRef(false);
  const [conflict, setConflict] = useState<{
    entry: OfficialCardCatalogEntry;
    existingName: string;
  } | null>(null);

  // Hold the shared non-blocking network indicator while downloading (never StandardModal, never blockInput).
  useEffect(() => {
    if (!downloading) return;
    return originalLoading.hold("network", {}, { downloadProgress: true }).release;
  }, [downloading !== null]);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError(null);
    setStaleBanner(null);
    const cachedBefore = getCachedOfficialMasters();
    const hasCachedBefore = Object.keys(cachedBefore).length > 0;
    if (hasCachedBefore) {
      setEntries(buildOfficialCardCatalog(cachedBefore).entries);
    }
    try {
      const refreshed = await ensureOfficialMusicLibrary(manager);
      const masters = getCachedOfficialMasters();
      const masterCount = Object.keys(masters).length;
      if (masterCount === 0) {
        throw new Error("no official masters available");
      }
      setEntries(buildOfficialCardCatalog(masters).entries);
      setStaleBanner(refreshed.error || masterCount < 4 ? "部分服务器卡牌目录未能更新，已显示可用数据" : null);
    } catch {
      if (hasCachedBefore) {
        setStaleBanner("未能更新官方卡牌目录，当前显示已缓存的旧目录");
      } else {
        setCatalogError("无法加载官方卡牌目录。\n请检查网络连接后重试。");
      }
    } finally {
      setLoadingCatalog(false);
    }
  }, [manager]);

  useEffect(() => {
    if (!open) return;
    setVisibleCount(PAGE_SIZE);
    setSelectedSituationId(null);
    void loadCatalog();
    return () => {
      importSessionRef.current += 1;
      savingRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      setDownloading(null);
    };
  }, [open, loadCatalog]);

  const characterOptions = useMemo<OriginalScrollPopupOption[]>(() => {
    const map = new Map<number, string>();
    for (const entry of entries) map.set(entry.characterId, entry.characterName);
    return [
      { key: "", label: "全部角色" },
      ...Array.from(map.entries())
        .sort((a, b) => a[1].localeCompare(b[1], "zh-CN"))
        .map(([id, name]) => ({ key: String(id), label: name })),
    ];
  }, [entries]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const idMatch = /^#?(\d+)$/.exec(kw);
    const targetId = idMatch ? Number(idMatch[1]) : null;
    const searchTerm = idMatch ? idMatch[1]! : kw;
    const matched = entries.filter((entry) => {
      if (rarity !== "" && entry.rarity !== rarity) return false;
      if (attribute !== "" && entry.attribute !== attribute) return false;
      if (bandId !== "" && entry.bandId !== bandId) return false;
      if (characterId !== "" && entry.characterId !== characterId) return false;
      if (skillCategory !== "all" && !getCardSkillCategories(entry.skill).includes(skillCategory)) return false;
      if (searchTerm) {
        const hay = `${entry.situationId} ${entry.title} ${entry.characterName} ${entry.bandName} ${entry.skill?.name ?? ""} ${entry.skill?.description ?? ""}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });
    const sorted = sortOfficialCardEntries(matched, sortKey, sortOrder, includeFullLimitBreak);
    if (targetId === null) return sorted;
    const exact = sorted.filter((entry) => entry.situationId === targetId);
    if (exact.length === 0) return sorted;
    const rest = sorted.filter((entry) => entry.situationId !== targetId);
    return [...exact, ...rest];
  }, [entries, keyword, rarity, attribute, bandId, characterId, skillCategory, sortKey, sortOrder, includeFullLimitBreak]);

  const selectedEntry = useMemo(
    () => (selectedSituationId === null ? null : filtered.find((entry) => entry.situationId === selectedSituationId) ?? null),
    [filtered, selectedSituationId],
  );

  const runImport = async (entry: OfficialCardCatalogEntry, cardIdOverride?: string) => {
    const sessionId = ++importSessionRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const isStale = () => importSessionRef.current !== sessionId || controller.signal.aborted;
    savingRef.current = false;
    const totalTasks = entry.expectedVariants.length * 3;
    let done = 0;
    setDownloading({ done: 0, total: totalTasks });

    try {
      const downloadedByVariant: Partial<Record<CardVariant, OfficialCardVariantImages>> = {};
      let sawCorrupt = false;
      for (const variant of entry.expectedVariants) {
        const fetched = await fetchOfficialCardVariantImages(entry, variant, {
          signal: controller.signal,
          onSlotDone: () => {
            if (isStale()) return;
            done += 1;
            setDownloading((prev) => (prev ? { ...prev, done } : null));
          },
          onCorrupt: () => {
            if (!isStale()) sawCorrupt = true;
          },
        });
        if (isStale()) return;
        downloadedByVariant[variant] = fetched;
      }

      if (isStale()) return;

      const usable = entry.expectedVariants.filter(
        (variant) => downloadedByVariant[variant]?.fullArt && downloadedByVariant[variant]?.squareThumb,
      );
      if (usable.length === 0) {
        onLibraryChanged(prefs, {
          tone: "error",
          message: sawCorrupt
            ? "从 Bestdori 下载的图片资源无效或已损坏，无法导入。\n请检查网络后重试。"
            : "无法从 Bestdori 获取该卡牌的有效卡面资源，导入失败。\n请检查网络后重试，或选择其他卡牌。",
        });
        return;
      }

      if (isStale()) return;
      // Block cancel synchronously and disable the button once saving starts so a write/overwrite cannot look cancelled.
      savingRef.current = true;
      setDownloading((prev) => (prev ? { ...prev, saving: true } : null));
      const built = await buildManifestFromOfficialEntry(entry, downloadedByVariant, {
        includeFullLimitBreak,
        cardIdOverride,
      });
      const saved = await saveCustomCard(manager, built.manifest, built.media, prefs);
      if (importSessionRef.current !== sessionId) return;
      onLibraryChanged(saved.prefs, {
        tone: "info",
        message: built.outcome.message,
      });
    } catch (error) {
      if (isStale() || (error instanceof DOMException && error.name === "AbortError")) return;
      onLibraryChanged(prefs, {
        tone: "error",
        message: formatCustomCardError(error, "save_failed").message,
      });
    } finally {
      if (importSessionRef.current === sessionId) {
        savingRef.current = false;
        abortRef.current = null;
        setDownloading(null);
      }
    }
  };

  const handleConfirmImport = async (entry: OfficialCardCatalogEntry) => {
    if (downloading) return;
    // Re-read library (including unreadable cards) before checking conflicts; abort if reading fails to prevent silent overwrite.
    const freshList = await onBeforeImportCheck();
    if (freshList === null) return;
    const existing = freshList.cards.find((card) => card.cardId === entry.cardId);
    if (existing) {
      setConflict({ entry, existingName: formatCardDisplayName(existing.manifest) });
      return;
    }
    if (freshList.broken.some((card) => card.cardId === entry.cardId)) {
      setConflict({ entry, existingName: "" });
      return;
    }
    void runImport(entry);
  };

  const handleConflictResolve = (resolution: CardConflictResolution) => {
    const current = conflict;
    setConflict(null);
    if (!current) return;
    if (resolution === "overwrite") void runImport(current.entry);
    else if (resolution === "save_as_new") void runImport(current.entry, generateCardId());
  };

  return (
    <>
      <StandardModal
        open={open}
        title="导入官方卡牌"
        cardClassName="card-library-modal"
        bodyClassName="card-library-body"
        onClose={onClose}
        closeDisabled={downloading !== null}
        actions={
          <OriginalButton
            tone="pink"
            disabled={downloading !== null || selectedEntry === null}
            onClick={() => selectedEntry && void handleConfirmImport(selectedEntry)}
          >
            导入卡牌
          </OriginalButton>
        }
      >
        {staleBanner && <div className="card-library-web-hint">{staleBanner}</div>}
        <div className="card-library-filters">
          <div className="card-library-search-box">
            <OriginalFormInput
              aria-label="搜索官方卡牌"
              placeholder="搜索称号、角色、技能或编号"
              value={keyword}
              onChange={(event) => { setKeyword(event.target.value); setVisibleCount(PAGE_SIZE); }}
            />
          </div>
          <OriginalScrollPopupList
            label="稀有度"
            width={216}
            oneLine
            options={RARITY_OPTIONS}
            value={rarity === "" ? "" : String(rarity)}
            onChange={(raw) => setRarity(raw === "" ? "" : Number(raw) as CardRarity)}
          />
          <OriginalScrollPopupList
            label="属性"
            width={216}
            oneLine
            options={ATTRIBUTE_OPTIONS}
            value={attribute}
            onChange={(raw) => setAttribute(raw as CardAttribute | "")}
          />
          <OriginalScrollPopupList
            label="乐队"
            width={284}
            oneLine
            options={BAND_OPTIONS}
            value={bandId === "" ? "" : String(bandId)}
            onChange={(raw) => setBandId(raw === "" ? "" : Number(raw))}
          />
          {characterOptions.length > 1 && (
            <OriginalScrollPopupList
              label="角色"
              width={220}
              oneLine
              options={characterOptions}
              value={characterId === "" ? "" : String(characterId)}
              onChange={(raw) => setCharacterId(raw === "" ? "" : Number(raw))}
            />
          )}
          <OriginalScrollPopupList
            label="技能"
            width={240}
            oneLine
            options={SKILL_OPTIONS}
            value={skillCategory}
            onChange={(val) => setSkillCategory(val as CardSkillCategory | "all")}
          />
          <OriginalScrollPopupList
            label="排序"
            width={216}
            oneLine
            options={SORT_OPTIONS}
            value={sortKey}
            onChange={(val) => setSortKey(val as OfficialCardSortKey)}
          />
          <OriginalButton
            tone="gray"
            className="card-btn-compact"
            onClick={() => setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
          >
            {sortOrder === "desc" ? "降序" : "升序"}
          </OriginalButton>
          <OriginalCheckBox
            label="含满突破"
            labelWidth={120}
            checked={includeFullLimitBreak}
            onChange={setIncludeFullLimitBreak}
          />
        </div>

        {loadingCatalog && entries.length === 0 ? (
          <div className="card-library-empty">正在加载官方卡牌目录……</div>
        ) : filtered.length === 0 ? (
          <div className="card-library-empty">未找到匹配的卡牌，可尝试更换关键词或筛选条件。</div>
        ) : (
          <>
            <div className="card-library-grid" role="list">
              {filtered.slice(0, visibleCount).map((entry) => {
                const defaultVariant: CardVariant = entry.expectedVariants.includes("after_training") ? "after_training" : "normal";
                const thumbUrl = officialCardAssetUrls(entry, defaultVariant).squareThumb[0] ?? null;
                const displayName = formatCardDisplayName(
                  { title: entry.title, character: { kind: "official", characterId: entry.characterId } },
                  { [entry.characterId]: entry.characterName },
                );
                const selected = selectedSituationId === entry.situationId;
                return (
                  <button
                    data-input-only=""
                    key={entry.situationId}
                    type="button"
                    aria-pressed={selected}
                    className={`card-library-item ${selected ? "is-selected" : ""}`}
                    disabled={downloading !== null}
                    onClick={() => setSelectedSituationId(entry.situationId)}
                  >
                    <CardThumbnail
                      artUrl={thumbUrl}
                      alt={displayName}
                      rarity={entry.rarity}
                      attribute={entry.attribute}
                      band={{ kind: "official", bandId: entry.bandId }}
                      variant={defaultVariant}
                      size={120}
                    />
                    <span className="card-library-item-title">{displayName}</span>
                    <span className="card-library-item-meta">
                      #{entry.situationId} · {entry.availableServers.includes("cn") ? "国服已实装" : entry.availableServers[0]?.toUpperCase()}
                    </span>
                  </button>
                );
              })}
            </div>
            {filtered.length > visibleCount && (
              <div style={{ display: "flex", justifyContent: "center" }}>
                <OriginalButton tone="gray" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                  加载更多（{visibleCount} / {filtered.length}）
                </OriginalButton>
              </div>
            )}
          </>
        )}
      </StandardModal>

      <OriginalChoiceDialog
        open={catalogError !== null}
        title="错误"
        message={catalogError ?? ""}
        onClose={() => { setCatalogError(null); onClose(); }}
        choices={[
          { label: "取消", action: () => { setCatalogError(null); onClose(); } },
          { label: "重试", tone: "pink", action: () => void loadCatalog() },
        ]}
      />

      {downloading && createPortal(
        <div className="card-download-pill" data-original-dialog-overlay="" role="status" aria-live="polite">
          <span>{`正在从 Bestdori 下载卡面资源（${downloading.done}/${downloading.total}）……`}</span>
          <OriginalButton
            tone="gray"
            disabled={Boolean(downloading.saving)}
            onClick={() => {
              if (savingRef.current || downloading.saving) return;
              importSessionRef.current += 1;
              const controller = abortRef.current;
              abortRef.current = null;
              controller?.abort();
              setDownloading(null);
              onLibraryChanged(prefs, { tone: "info", message: "已取消导入" });
            }}
          >
            取消
          </OriginalButton>
        </div>,
        document.body,
      )}

      <CardConflictDialog
        open={conflict !== null}
        existingCardName={conflict?.existingName ?? ""}
        onResolve={handleConflictResolve}
      />
    </>
  );
}
