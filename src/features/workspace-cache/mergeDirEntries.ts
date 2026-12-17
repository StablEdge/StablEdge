import type { DirEntry } from "../../generated/commands";

export interface DirEntriesMerge {
  /** 合并后的子项：没变的条目沿用旧对象，整体没变时就是旧数组本身。 */
  entries: DirEntry[];
  /** 内容（顺序、条目）是否有变化。 */
  changed: boolean;
  /** 旧列表里有、新列表里没有（或文件与目录互换）的路径；改名表现为旧名在此、新名新增。 */
  removed: string[];
}

function sameEntry(a: DirEntry, b: DirEntry): boolean {
  return a.path === b.path && a.name === b.name && a.is_dir === b.is_dir;
}

/**
 * 把一次重新读盘的结果按差异合并进已显示的子项。
 *
 * 校准时不整体替换：没变的条目保持原对象引用，`memo` 的树节点就不会重渲，按路径做 key
 * 的子节点也不会卸载，展开态和滚动位置都留得住；只有新增、删除、改名的条目真正变化。
 */
export function mergeDirEntries(
  prev: readonly DirEntry[] | null,
  next: DirEntry[],
): DirEntriesMerge {
  if (!prev) return { entries: next, changed: true, removed: [] };
  const prevByPath = new Map(prev.map((entry) => [entry.path, entry]));
  const nextByPath = new Map(next.map((entry) => [entry.path, entry]));
  let changed = prev.length !== next.length;
  const entries = next.map((entry, index) => {
    const old = prevByPath.get(entry.path);
    const kept = old && sameEntry(old, entry) ? old : entry;
    if (kept !== prev[index]) changed = true;
    return kept;
  });
  const removed = prev
    .filter((entry) => nextByPath.get(entry.path)?.is_dir !== entry.is_dir)
    .map((entry) => entry.path);
  return { entries: changed ? entries : (prev as DirEntry[]), changed, removed };
}
