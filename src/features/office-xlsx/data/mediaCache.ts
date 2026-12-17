/**
 * 图片字节缓存（设计 § 对象显示「浮动图片」、附录 A.5）：按 mediaId 经 query{kind:"media"} 取，
 * 解成 Blob URL 给 <img> / SVG <image> 用。每个会话一份，LRU，总字节上限 64 MB；
 * 正在显示的（引用计数 > 0）不淘汰，卸载后才可能被淘汰并 revoke。会话重开时整份清掉（图片可能被替换）。
 */
import { useEffect, useState } from "react";

import type { XlsxSessionHandle } from "./xlsxSessionClient";

export const XLSX_MEDIA_CACHE_BYTES = 64 * 1024 * 1024;

/** <img> 能直接画的格式；EMF / WMF / TIFF 等画占位框。 */
const DRAWABLE_MIME: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/bmp",
  "image/webp",
  "image/svg+xml",
]);

export type XlsxMediaState =
  | { status: "loading" }
  | { status: "ready"; url: string; mime: string }
  | { status: "tooLarge" | "undrawable" | "error"; mime: string | null };

type Entry = {
  state: XlsxMediaState;
  bytes: number;
  refs: number;
  promise: Promise<XlsxMediaState> | null;
};

function base64ToBytes(base64: string) {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i);
  return out;
}

export class XlsxMediaCache {
  private readonly entries = new Map<string, Entry>();
  private total = 0;

  constructor(
    private readonly session: Pick<XlsxSessionHandle, "query">,
    private readonly budget = XLSX_MEDIA_CACHE_BYTES,
  ) {}

  peek(mediaId: string): XlsxMediaState | undefined {
    return this.entries.get(mediaId)?.state;
  }

  /** 取图（并发调用共用一次请求）；结果留在缓存里，淘汰规则见文件头。 */
  load(mediaId: string): Promise<XlsxMediaState> {
    const hit = this.entries.get(mediaId);
    if (hit) {
      this.touch(mediaId, hit);
      return hit.promise ?? Promise.resolve(hit.state);
    }
    const entry: Entry = { state: { status: "loading" }, bytes: 0, refs: 0, promise: null };
    this.entries.set(mediaId, entry);
    entry.promise = this.fetch(mediaId).then((state) => {
      entry.promise = null;
      if (this.entries.get(mediaId) !== entry) {
        // 等待期间被 clear 掉了：这份不再进缓存
        if (state.status === "ready") URL.revokeObjectURL(state.url);
        return state;
      }
      entry.state = state;
      this.total += entry.bytes;
      this.evict();
      return state;
    });
    return entry.promise;
  }

  retain(mediaId: string): void {
    const entry = this.entries.get(mediaId);
    if (entry) entry.refs += 1;
  }

  release(mediaId: string): void {
    const entry = this.entries.get(mediaId);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    this.evict();
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      if (entry.state.status === "ready") URL.revokeObjectURL(entry.state.url);
    }
    this.entries.clear();
    this.total = 0;
  }

  private touch(mediaId: string, entry: Entry): void {
    // Map 按插入顺序迭代：删掉再放回 = 移到最近使用
    this.entries.delete(mediaId);
    this.entries.set(mediaId, entry);
  }

  private evict(): void {
    if (this.total <= this.budget) return;
    for (const [mediaId, entry] of this.entries) {
      if (this.total <= this.budget) return;
      if (entry.refs > 0 || entry.promise) continue;
      if (entry.state.status === "ready") URL.revokeObjectURL(entry.state.url);
      this.entries.delete(mediaId);
      this.total -= entry.bytes;
    }
  }

  private async fetch(mediaId: string): Promise<XlsxMediaState> {
    try {
      const result = await this.session.query({ kind: "media", mediaId });
      if (result.kind !== "media") return { status: "error", mime: null };
      if (result.tooLarge) return { status: "tooLarge", mime: result.mime };
      if (!DRAWABLE_MIME.has(result.mime)) return { status: "undrawable", mime: result.mime };
      const bytes = base64ToBytes(result.base64);
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
      const entry = this.entries.get(mediaId);
      if (entry) entry.bytes = bytes.byteLength;
      return { status: "ready", url, mime: result.mime };
    } catch {
      return { status: "error", mime: null };
    }
  }
}

const caches = new WeakMap<XlsxSessionHandle, XlsxMediaCache>();

/** 会话对应的缓存；第一次取时建，并在会话重开时清空。 */
export function xlsxMediaCache(session: XlsxSessionHandle): XlsxMediaCache {
  let cache = caches.get(session);
  if (!cache) {
    const created = new XlsxMediaCache(session);
    session.onReopen(() => created.clear());
    caches.set(session, created);
    cache = created;
  }
  return cache;
}

/** 组件里用：挂载时占用、卸载时释放；mediaId 为 null 时不取。 */
export function useXlsxMedia(session: XlsxSessionHandle, mediaId: string | null): XlsxMediaState {
  const cache = xlsxMediaCache(session);
  const [state, setState] = useState<XlsxMediaState>(
    () => (mediaId && cache.peek(mediaId)) || { status: "loading" },
  );
  useEffect(() => {
    if (!mediaId) return undefined;
    let alive = true;
    setState(cache.peek(mediaId) ?? { status: "loading" });
    void cache.load(mediaId).then((next) => {
      if (alive) setState(next);
    });
    cache.retain(mediaId);
    return () => {
      alive = false;
      cache.release(mediaId);
    };
  }, [cache, mediaId]);
  return state;
}
