/**
 * 图片来源加载：当前张 + 相邻 `MEDIA_VIEWER_PRELOAD_RADIUS` 张预读成 data URL，
 * 超出窗口的缓存丢弃（方案 §4）。视频不走这里（见 `MediaVideoStage`）。
 */
import { useEffect, useRef, useState } from "react";
import { MEDIA_VIEWER_PRELOAD_RADIUS } from "./mediaViewerConstants";
import type { MediaItem } from "./mediaViewerTypes";
import { loadMediaSrc } from "./mediaActions";

export type MediaSourceState =
  | { status: "loading" }
  | { status: "ready"; src: string }
  | { status: "failed" };

type Entry = { src: string } | { failed: true };
const LOADING: MediaSourceState = { status: "loading" };
const FAILED: MediaSourceState = { status: "failed" };

/** 预读窗口内需要经宿主读取的图片项（含当前张）。 */
export function preloadWindow(items: readonly MediaItem[], index: number): MediaItem[] {
  const start = Math.max(0, index - MEDIA_VIEWER_PRELOAD_RADIUS);
  const end = Math.min(items.length, index + MEDIA_VIEWER_PRELOAD_RADIUS + 1);
  return items.slice(start, end).filter((item) => item.kind === "image" && !item.src && item.path);
}

export function useMediaSource(items: readonly MediaItem[], index: number): MediaSourceState {
  const [cache, setCache] = useState<ReadonlyMap<string, Entry>>(() => new Map());
  // 已发出的读取（含进行中）；窗口外的会被移除，再次进入窗口时重新读取。
  const requested = useRef(new Set<string>());
  const current = items[index];

  useEffect(() => {
    const wanted = preloadWindow(items, index);
    const keys = new Set(wanted.map((item) => item.sourceKey));
    for (const key of [...requested.current]) {
      if (!keys.has(key)) requested.current.delete(key);
    }
    setCache((previous) => {
      const kept = new Map([...previous].filter(([key]) => keys.has(key)));
      return kept.size === previous.size ? previous : kept;
    });
    for (const item of wanted) {
      if (requested.current.has(item.sourceKey)) continue;
      requested.current.add(item.sourceKey);
      void loadMediaSrc(item)
        .then((src): Entry => ({ src }))
        .catch((): Entry => ({ failed: true }))
        .then((entry) => {
          if (!requested.current.has(item.sourceKey)) return;
          setCache((previous) => new Map(previous).set(item.sourceKey, entry));
        });
    }
  }, [items, index]);

  if (!current) return FAILED;
  if (current.src) return { status: "ready", src: current.src };
  if (!current.path) return FAILED;
  const entry = cache.get(current.sourceKey);
  if (!entry) return LOADING;
  return "src" in entry ? { status: "ready", src: entry.src } : FAILED;
}
