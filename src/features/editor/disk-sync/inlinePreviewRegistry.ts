/**
 * 编辑器里内嵌 HTML 预览（`HtmlPreview`）的登记表。
 *
 * 内嵌预览把 CSS / 图片内联进 srcdoc，HTML 正文没变时不会重算。每个预览内联完后把读过的
 * 依赖文件登记到这里（附一份修改时间快照）；磁盘同步命中依赖、或全量核对时快照变了，就
 * 回调 `onStale` 让它重新内联。HTML 正文本身的变化走编辑器标签重载，不在这里处理。
 */
import {
  diskSnapshotChanged,
  takeDiskSnapshot,
  touchesAny,
  type DiskSnapshot,
} from "./diskSnapshot";

interface InlinePreviewEntry {
  deps: readonly string[];
  snapshot: DiskSnapshot | null;
  onStale: () => void;
}

const entries = new Map<number, InlinePreviewEntry>();
let nextId = 0;

/** 登记一个内嵌预览；返回 id（更新依赖与注销用）。 */
export function registerInlinePreview(onStale: () => void): number {
  nextId += 1;
  entries.set(nextId, { deps: [], snapshot: null, onStale });
  return nextId;
}

export function unregisterInlinePreview(id: number): void {
  entries.delete(id);
}

/** 内联完成后更新依赖列表并记下快照。 */
export async function setInlinePreviewDeps(id: number, deps: readonly string[]): Promise<void> {
  const entry = entries.get(id);
  if (!entry) return;
  entry.deps = deps;
  entry.snapshot = null;
  const snapshot = await takeDiskSnapshot(deps);
  // 等快照期间依赖可能又换了一批，只认最新的那次。
  if (entries.get(id) === entry && entry.deps === deps) entry.snapshot = snapshot;
}

async function isStale(
  entry: InlinePreviewEntry,
  paths: readonly string[] | null,
): Promise<boolean> {
  if (entry.deps.length === 0) return false;
  if (paths) return touchesAny(paths, entry.deps);
  if (!entry.snapshot) return false;
  const next = await takeDiskSnapshot(entry.deps);
  const changed = diskSnapshotChanged(entry.snapshot, next);
  entry.snapshot = next;
  return changed;
}

/** 让依赖受影响的内嵌预览重新内联，返回触发的预览数。 */
export async function refreshInlinePreviews(paths: readonly string[] | null): Promise<number> {
  const stale = await Promise.all(
    [...entries.values()].map(async (entry) => ((await isStale(entry, paths)) ? entry : null)),
  );
  let count = 0;
  for (const entry of stale) {
    if (!entry) continue;
    entry.onStale();
    count += 1;
  }
  return count;
}

/** 仅测试用。 */
export function resetInlinePreviewRegistryForTest(): void {
  entries.clear();
}
