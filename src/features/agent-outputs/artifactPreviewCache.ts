/**
 * 产物卡预览的模块级缓存与并发闸（产物卡方案 C，设计稿说明 §3.4 / §3.5）。
 *
 * - 缓存：LRU Map，key 是「resolve 后的绝对路径|fileSize|createdAt」，最多 64 条。
 *   缩略图 Data URL 和文本信息（行数、`<title>`、前几行）放同一条里。不做磁盘缓存。
 * - 并发闸：缩略图与文本读取共用，最多同时 3 个任务；还没轮到就卸载的任务直接跳过，不占名额。
 */
import type { ArtifactTextMeta } from "./artifactKind";
import type { ArtifactItem } from "./types";

export const ARTIFACT_PREVIEW_CACHE_LIMIT = 64;
export const ARTIFACT_PREVIEW_MAX_CONCURRENT = 3;

export interface ArtifactPreviewEntry {
  thumb?: string;
  text?: ArtifactTextMeta;
}

const cache = new Map<string, ArtifactPreviewEntry>();

export function artifactPreviewKey(
  path: string,
  item: Pick<ArtifactItem, "fileSize" | "createdAt">,
): string {
  return `${path}|${item.fileSize}|${item.createdAt ?? 0}`;
}

/** 命中时挪到最新，淘汰从最久没用的开始。 */
export function readArtifactPreviewCache(key: string): ArtifactPreviewEntry | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function writeArtifactPreviewCache(key: string, patch: ArtifactPreviewEntry): void {
  const merged = { ...cache.get(key), ...patch };
  cache.delete(key);
  cache.set(key, merged);
  while (cache.size > ARTIFACT_PREVIEW_CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

let running = 0;
const queue: Array<() => void> = [];

function pump(): void {
  while (running < ARTIFACT_PREVIEW_MAX_CONCURRENT && queue.length > 0) {
    queue.shift()?.();
  }
}

/**
 * 排队执行一个读取任务。轮到时 `isCancelled()` 已为真（组件卸载 / 换了产物）就不执行，返回 null；
 * 任务抛错也返回 null，由调用方按失败处理。
 */
export function runArtifactPreviewTask<T>(
  task: () => Promise<T>,
  isCancelled: () => boolean,
): Promise<T | null> {
  return new Promise((resolve) => {
    queue.push(() => {
      if (isCancelled()) {
        resolve(null);
        return;
      }
      running += 1;
      task()
        .then(resolve, () => resolve(null))
        .finally(() => {
          running -= 1;
          pump();
        });
    });
    pump();
  });
}

/** 仅测试用：清空缓存和队列。 */
export function resetArtifactPreviewStateForTests(): void {
  cache.clear();
  queue.length = 0;
  running = 0;
}
