import { useCallback, useEffect, useState } from "react";
import { officialCardAssetUrls, type OfficialCardCatalogEntry } from "../../cards/officialCatalog";
import type { CardVariant } from "../../cards/manifest";

export interface OfficialCardArtState {
  readonly url: string | null;
  readonly loading: boolean;
  readonly error: boolean;
  readonly retry: () => void;
}

const MAX_THUMB_CONCURRENCY = 6;
const MAX_THUMB_CACHE = 800;

interface ThumbTask {
  readonly url: string;
  cancelled: boolean;
  started: boolean;
  img: HTMLImageElement | null;
  readonly onReady: () => void;
}

// Cache only successful loads so transient network errors can be retried on future mounts/scrolls.
const loadedThumbUrls = new Set<string>();
const thumbQueue: ThumbTask[] = [];
const activeThumbs = new Set<ThumbTask>();
let activeFullArtCount = 0;
let listScrolling = false;

function rememberLoadedThumb(url: string): void {
  if (loadedThumbUrls.size >= MAX_THUMB_CACHE && !loadedThumbUrls.has(url)) {
    const oldest = loadedThumbUrls.values().next().value;
    if (oldest !== undefined) loadedThumbUrls.delete(oldest);
  }
  loadedThumbUrls.add(url);
}

function abortImageElement(img: HTMLImageElement | null): void {
  if (!img) return;
  img.onload = null;
  img.onerror = null;
  img.src = "";
  img.removeAttribute("src");
}

function pauseInFlightThumbnails(): void {
  const interrupted = Array.from(activeThumbs);
  activeThumbs.clear();
  for (let i = interrupted.length - 1; i >= 0; i -= 1) {
    const task = interrupted[i]!;
    abortImageElement(task.img);
    task.img = null;
    task.started = false;
    if (!task.cancelled) {
      thumbQueue.unshift(task);
    }
  }
}

function pumpThumbnailQueue(): void {
  if (activeFullArtCount > 0 || listScrolling) return;
  while (activeThumbs.size < MAX_THUMB_CONCURRENCY && thumbQueue.length > 0) {
    const task = thumbQueue.shift()!;
    if (task.cancelled) continue;
    if (loadedThumbUrls.has(task.url)) {
      task.onReady();
      continue;
    }
    task.started = true;
    const img = new Image();
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    if ("fetchPriority" in img) {
      (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
    }
    task.img = img;
    activeThumbs.add(task);

    const finish = (ok: boolean) => {
      if (task.img !== img) return;
      img.onload = null;
      img.onerror = null;
      task.img = null;
      activeThumbs.delete(task);
      if (!task.cancelled && ok) {
        rememberLoadedThumb(task.url);
        task.onReady();
      }
      pumpThumbnailQueue();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = task.url;
  }
}

/** Updates global official-list scroll state; pauses/aborts thumbnails while scrolling and resumes once idle. */
export function setOfficialThumbScrolling(scrolling: boolean): void {
  if (listScrolling === scrolling) return;
  listScrolling = scrolling;
  if (scrolling) {
    pauseInFlightThumbnails();
  } else {
    pumpThumbnailQueue();
  }
}

function enqueueThumb(url: string, onReady: () => void): () => void {
  const task: ThumbTask = { url, cancelled: false, started: false, img: null, onReady };
  thumbQueue.push(task);
  pumpThumbnailQueue();
  return () => {
    task.cancelled = true;
    if (task.started) {
      abortImageElement(task.img);
      task.img = null;
      activeThumbs.delete(task);
      pumpThumbnailQueue();
    } else {
      const idx = thumbQueue.indexOf(task);
      if (idx >= 0) thumbQueue.splice(idx, 1);
    }
  };
}

/**
 * Preloads an official thumbnail via a controlled Image() instance so off-screen unmounts
 * and full-art loads can synchronously abort in-flight sockets, then hands the cached URL
 * to the display <img> (matching referrerPolicy for zero duplicate requests).
 */
export function useOfficialCardThumb(url: string | null, scrolling: boolean): string | null {
  const [loadedUrl, setLoadedUrl] = useState<string | null>(() => (url && loadedThumbUrls.has(url) ? url : null));

  useEffect(() => {
    if (!url) {
      setLoadedUrl(null);
      return;
    }
    if (loadedThumbUrls.has(url)) {
      setLoadedUrl(url);
      return;
    }
    setLoadedUrl(null);
    if (scrolling) return;
    return enqueueThumb(url, () => {
      setLoadedUrl(url);
    });
  }, [url, scrolling]);

  return loadedUrl;
}

/** Loads remote full-art URL candidates for an official catalog card, aborting in-flight thumbnails first. */
export function useOfficialCardArt(
  entry: OfficialCardCatalogEntry | null,
  variant: CardVariant,
): OfficialCardArtState {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((prev) => prev + 1), []);

  useEffect(() => {
    if (!entry) {
      setUrl(null);
      setLoading(false);
      setError(false);
      return;
    }
    const candidates = officialCardAssetUrls(entry, variant).fullArt;
    if (candidates.length === 0) {
      setUrl(null);
      setLoading(false);
      setError(true);
      return;
    }
    let active = true;
    let released = false;
    let currentImg: HTMLImageElement | null = null;
    let cancelPending: (() => void) | null = null;

    const releaseFullArt = () => {
      if (released) return;
      released = true;
      activeFullArtCount = Math.max(0, activeFullArtCount - 1);
      pumpThumbnailQueue();
    };

    activeFullArtCount += 1;
    pauseInFlightThumbnails();
    setLoading(true);
    setError(false);
    setUrl(null);

    void (async () => {
      try {
        // Yield briefly so Chromium processes thumbnail socket cancellations before opening full art.
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => {
            cancelPending = null;
            resolve();
          }, 20);
          cancelPending = () => {
            window.clearTimeout(timer);
            resolve();
          };
        });
        for (const candidate of candidates) {
          if (!active) return;
          const ok = await new Promise<boolean>((resolve) => {
            const img = new Image();
            img.decoding = "async";
            img.referrerPolicy = "no-referrer";
            if ("fetchPriority" in img) {
              (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "high";
            }
            currentImg = img;
            cancelPending = () => {
              cancelPending = null;
              if (currentImg === img) currentImg = null;
              abortImageElement(img);
              resolve(false);
            };
            img.onload = () => {
              cancelPending = null;
              if (currentImg === img) currentImg = null;
              resolve(true);
            };
            img.onerror = () => {
              cancelPending = null;
              if (currentImg === img) currentImg = null;
              resolve(false);
            };
            img.src = candidate;
          });
          if (!active) return;
          if (ok) {
            setUrl(candidate);
            setLoading(false);
            return;
          }
        }
        if (active) {
          setLoading(false);
          setError(true);
        }
      } finally {
        releaseFullArt();
      }
    })();

    return () => {
      active = false;
      cancelPending?.();
      cancelPending = null;
      abortImageElement(currentImg);
      currentImg = null;
      releaseFullArt();
    };
  }, [entry, variant, attempt]);

  return { url, loading, error, retry };
}
