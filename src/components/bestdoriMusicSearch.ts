import { isNetworkUnreachable } from "../services/downloadError";
import { userFacingReason } from "../services/userFacingError";
import { appLog } from "../logging/applicationLogger";
import { fetchBestdoriCommunityPostDetails, isBestdoriChartPost, searchBestdoriCommunityCharts,
  type BestdoriPostInfo } from "../services/bestdori/api";
import type { MusicSelectionEntry } from "./musicSelectionData";

export interface BestdoriMusicFilter {
  id: string; keyword: string; artist: string;
  difficulty: number | null; minimum: number; maximum: number;
  order: "TIME_DESC" | "TIME_ASC";
}
export const BESTDORI_LEVEL_MIN = 1;
export const BESTDORI_LEVEL_MAX = 35;
export const DEFAULT_BESTDORI_FILTER: BestdoriMusicFilter = {
  id: "", keyword: "", artist: "", difficulty: null, minimum: BESTDORI_LEVEL_MIN, maximum: BESTDORI_LEVEL_MAX, order: "TIME_DESC",
};
/** Keep retained selections inside the source's current range before rendering or filtering. */
export function normalizeBestdoriMusicFilter(filter: BestdoriMusicFilter): BestdoriMusicFilter {
  const maximum = Math.min(BESTDORI_LEVEL_MAX, Math.max(BESTDORI_LEVEL_MIN, filter.maximum));
  // StarDualSlider clamps the lower endpoint to the upper, without swapping endpoints.
  const minimum = Math.min(maximum, Math.max(BESTDORI_LEVEL_MIN, filter.minimum));
  return minimum === filter.minimum && maximum === filter.maximum ? filter : { ...filter, minimum, maximum };
}
export function bestdoriSearchKey(filter: BestdoriMusicFilter): string {
  return JSON.stringify([filter.id.trim(), filter.keyword.trim(), filter.order]);
}
const difficulties = ["EASY", "NORMAL", "HARD", "EXPERT", "SPECIAL"] as const;
/** Text, story and comment posts are not charts; looking one up by id lists nothing. */
export function bestdoriMusicEntry(post: BestdoriPostInfo, id: number): MusicSelectionEntry | null {
  if (!isBestdoriChartPost(post) || !Number.isSafeInteger(id) || id <= 0) return null;
  return { id, title: post.title, artists: post.artists, difficulty: difficulties[post.diff], level: String(post.level), post };
}
export function matchesBestdoriMusic(entry: MusicSelectionEntry, filter: BestdoriMusicFilter): boolean {
  return entry.artists.toLocaleLowerCase().includes(filter.artist.trim().toLocaleLowerCase()) &&
    (filter.difficulty === null || entry.difficulty === difficulties[filter.difficulty]) &&
    Number(entry.level) >= filter.minimum && Number(entry.level) <= filter.maximum;
}
export interface BestdoriSearchPage { entries: readonly MusicSelectionEntry[]; nextOffset: number; hasMore: boolean }
export async function fetchBestdoriMusicPage(filter: BestdoriMusicFilter, offset: number): Promise<BestdoriSearchPage> {
  if (filter.id.trim()) {
    if (offset || !/^[1-9]\d*$/.test(filter.id.trim()) || !Number.isSafeInteger(Number(filter.id)))
      return { entries: [], nextOffset: offset, hasMore: false };
    const id = Number(filter.id), response = await fetchBestdoriCommunityPostDetails(id);
    // A missing or removed post answers result false: nothing to list.
    const entry = response.result ? bestdoriMusicEntry(response.post, id) : null;
    return { entries: entry ? [entry] : [], nextOffset: 1, hasMore: false };
  }
  const response = await searchBestdoriCommunityCharts(filter.keyword.trim(), filter.order, offset);
  const entries = response.posts.map(post => bestdoriMusicEntry(post, post.id))
    .filter((entry): entry is MusicSelectionEntry => !!entry);
  const nextOffset = offset + response.pageLength;
  return { entries, nextOffset, hasMore: response.pageLength > 0 && nextOffset < response.count };
}

export interface BestdoriSearchState {
  entries: readonly MusicSelectionEntry[]; offset: number; hasMore: boolean; loading: boolean; error: string;
  /** Whether `error` is the network or the server not being reached. */
  unreachable?: boolean;
}
/** A page owns this session. Old responses cannot mutate a new query or a closed page. */
export class BestdoriMusicSearch {
  state: BestdoriSearchState = { entries: [], offset: 0, hasMore: true, loading: false, error: "" };
  private generation = 0;
  private cached: readonly MusicSelectionEntry[] = [];
  private filter = DEFAULT_BESTDORI_FILTER;
  constructor(private readonly notify: (state: BestdoriSearchState) => void,
    private readonly fetchPage = fetchBestdoriMusicPage) {}
  private publish(changes: Partial<BestdoriSearchState>) {
    // A new error text replaces the old one's cause with it.
    this.state = { ...this.state, ..."error" in changes ? { unreachable: false } : {}, ...changes }; this.notify(this.state);
  }
  reset(filter: BestdoriMusicFilter) {
    this.generation++; this.filter = { ...normalizeBestdoriMusicFilter(filter) }; this.cached = [];
    this.publish({ entries: [], offset: 0, hasMore: true, loading: false, error: "" });
  }
  /** Local predicates never discard downloaded pages or advance/reset the server cursor. */
  updateFilter(filter: BestdoriMusicFilter) {
    this.filter = { ...normalizeBestdoriMusicFilter(filter) };
    this.publish({ entries: this.cached.filter(entry => matchesBestdoriMusic(entry, this.filter)) });
  }
  dispose() { this.generation++; }
  async next(): Promise<void> {
    if (this.state.loading || !this.state.hasMore) return;
    const generation = this.generation, offset = this.state.offset;
    this.publish({ loading: true, error: "" });
    try {
      const page = await this.fetchPage(this.filter, offset);
      if (generation !== this.generation) return;
      const ids = new Set(this.cached.map(entry => entry.id));
      const added = page.entries.filter(entry => { if (ids.has(entry.id)) return false; ids.add(entry.id); return true; });
      this.cached = [...this.cached, ...added];
      this.publish({ entries: this.cached.filter(entry => matchesBestdoriMusic(entry, this.filter)),
        offset: page.nextOffset, hasMore: page.hasMore });
    } catch (error) {
      const reason = userFacingReason(error);
      if (reason === null) appLog("error", "music-selection.bestdori-search-failed", { error });
      if (generation === this.generation) this.publish({ error: reason ?? "无法读取 Bestdori 社区的谱面列表，请稍后重试。",
        unreachable: isNetworkUnreachable(error) });
    } finally {
      if (generation === this.generation) this.publish({ loading: false });
    }
  }
}
