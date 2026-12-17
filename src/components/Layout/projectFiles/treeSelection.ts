/** 文件树节点上的路径标记，供可见顺序查询与 Shift 范围选择。 */
export const TREE_PATH_ATTR = "data-tree-path";

/** 按当前 DOM 顺序收集容器内可见树节点路径（已展开的才在 DOM 中）。 */
export function collectVisibleTreePaths(container: HTMLElement | null): string[] {
  if (!container) return [];
  return [...container.querySelectorAll(`[${TREE_PATH_ATTR}]`)]
    .map((el) => el.getAttribute(TREE_PATH_ATTR))
    .filter((path): path is string => Boolean(path));
}

/**
 * Shift 范围选择：从锚点到目标（含两端），按可见顺序切片。
 * 锚点或目标不在可见列表中时退化为只选目标，并把目标作为新锚点。
 */
export function rangeSelectPaths(
  visible: string[],
  anchor: string | null,
  target: string,
): { paths: string[]; nextAnchor: string | null } {
  const to = visible.indexOf(target);
  const from = anchor ? visible.indexOf(anchor) : -1;
  if (to < 0) {
    return { paths: [target], nextAnchor: target };
  }
  if (from < 0) {
    return { paths: [target], nextAnchor: target };
  }
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return { paths: visible.slice(start, end + 1), nextAnchor: anchor };
}
