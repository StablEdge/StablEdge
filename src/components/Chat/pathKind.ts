import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import {
  PATH_KIND_CACHE_MAX_ENTRIES,
  PATH_KIND_MISSING_TTL_MS,
} from "../../features/chat/markdown-links/constants";
import { LruMap } from "../../features/workspace-cache";

export type PathKind = "file" | "dir" | "missing";

/**
 * 同一条回复里同一路径常出现多次，且列表重渲时会反复挂载，按路径缓存。
 * 不存在的结果只短暂缓存：agent 常在提到路径之后才真正写出该文件。
 * 条数有上限（按最近使用淘汰），读到过期条目就删掉，不再只增不减。
 */
const FOUND_TTL_MS = 60_000;
const MISSING_TTL_MS = PATH_KIND_MISSING_TTL_MS;

const cache = new LruMap<string, { kind: PathKind; at: number }>(PATH_KIND_CACHE_MAX_ENTRIES);
const inflight = new Map<string, Promise<PathKind>>();

export function cachedPathKind(path: string): PathKind | undefined {
  const hit = cache.get(path);
  if (!hit) return undefined;
  const ttl = hit.kind === "missing" ? MISSING_TTL_MS : FOUND_TTL_MS;
  if (Date.now() - hit.at < ttl) return hit.kind;
  cache.delete(path);
  return undefined;
}

/** 当前缓存条数（单测用）。 */
export function pathKindCacheSizeForTest(): number {
  return cache.size;
}

export function loadPathKind(path: string): Promise<PathKind> {
  const fresh = cachedPathKind(path);
  if (fresh) return Promise.resolve(fresh);
  let pending = inflight.get(path);
  if (!pending) {
    pending = invokeCmd(CMD.FS_STAT, { path })
      .then((meta): PathKind => (meta.is_file ? "file" : "dir"))
      .catch((): PathKind => "missing")
      .then((kind) => {
        cache.set(path, { kind, at: Date.now() });
        inflight.delete(path);
        return kind;
      });
    inflight.set(path, pending);
  }
  return pending;
}

export function resetPathKindCacheForTest(): void {
  cache.clear();
  inflight.clear();
}
