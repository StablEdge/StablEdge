/**
 * 侧栏项目拖动排序的落点规则（纯函数，不碰 DOM）。
 *
 * - 「缝」(gap) 指插入位置：gap = k 表示放在第 k 个项目之前，n 表示放到末尾。
 * - 指针越过某个项目标题行的竖直中线即算越过该项目；CI/CD、全局等固定抽屉不在
 *   `items` 里，指针停在它们上面时自然落到 gap 0（第一个项目之上），不会越过它们。
 * - 不改置顶状态：置顶段与普通段各自独立，落点夹到源项目所在段的首 / 尾。
 * - 放回原位（gap 等于源下标或源下标 + 1）视为无变化，不写入。
 */

export interface SortItem {
  uuid: string;
  pinned: boolean;
}

/** 竖直方向的一段范围（视口坐标）。 */
export interface VerticalSpan {
  top: number;
  bottom: number;
}

/** 指针下方的原始缝：中线在指针之上的项目个数。 */
export function rawGapIndex(midlines: readonly number[], pointerY: number): number {
  let gap = 0;
  for (const mid of midlines) {
    if (pointerY > mid) gap += 1;
    else break;
  }
  return gap;
}

/** 源项目所在段（置顶 / 普通）允许的缝范围，闭区间。 */
export function segmentGapBounds(
  items: readonly SortItem[],
  sourceIndex: number,
): { min: number; max: number } {
  const pinned = items[sourceIndex].pinned;
  let min = sourceIndex;
  while (min > 0 && items[min - 1].pinned === pinned) min -= 1;
  let max = sourceIndex + 1;
  while (max < items.length && items[max].pinned === pinned) max += 1;
  return { min, max };
}

/** 把原始缝夹进源项目所在段；源项目不在列表里时返回 `null`。 */
export function resolveSortGap(
  items: readonly SortItem[],
  sourceUuid: string,
  midlines: readonly number[],
  pointerY: number,
): number | null {
  const sourceIndex = items.findIndex((item) => item.uuid === sourceUuid);
  if (sourceIndex < 0 || midlines.length !== items.length) return null;
  const { min, max } = segmentGapBounds(items, sourceIndex);
  return Math.min(max, Math.max(min, rawGapIndex(midlines, pointerY)));
}

/** 缝是否就是源项目原位（放下不产生变化）。 */
export function isNoopGap(sourceIndex: number, gap: number): boolean {
  return gap === sourceIndex || gap === sourceIndex + 1;
}

/** 把源项目移到缝上，得到新的完整 uuid 顺序；无变化或源不存在时返回 `null`。 */
export function reorderByGap(
  uuids: readonly string[],
  sourceUuid: string,
  gap: number,
): string[] | null {
  const from = uuids.indexOf(sourceUuid);
  if (from < 0 || gap < 0 || gap > uuids.length || isNoopGap(from, gap)) return null;
  const next = uuids.filter((uuid) => uuid !== sourceUuid);
  next.splice(gap > from ? gap - 1 : gap, 0, sourceUuid);
  return next;
}

/** 一次指针位置对应的完整落点：插入缝 + 新顺序（`null` = 不写入）。 */
export interface SortDropPlan {
  gap: number;
  uuids: string[] | null;
}

export function planSortDrop(
  items: readonly SortItem[],
  sourceUuid: string,
  midlines: readonly number[],
  pointerY: number,
): SortDropPlan | null {
  const gap = resolveSortGap(items, sourceUuid, midlines, pointerY);
  if (gap === null) return null;
  const uuids = reorderByGap(
    items.map((item) => item.uuid),
    sourceUuid,
    gap,
  );
  return { gap, uuids };
}

/** 插入线所在的竖直坐标：相邻两项之间取缝隙中点，首尾贴边。 */
export function insertionLineY(spans: readonly VerticalSpan[], gap: number): number | null {
  if (spans.length === 0 || gap < 0 || gap > spans.length) return null;
  if (gap === 0) return spans[0].top;
  if (gap === spans.length) return spans[spans.length - 1].bottom;
  return (spans[gap - 1].bottom + spans[gap].top) / 2;
}

/** 本地乐观更新：按给定 uuid 顺序重排对象；未列出的项保持原相对顺序接在末尾。 */
export function applyUuidOrder<T extends { uuid: string }>(
  list: readonly T[],
  uuids: readonly string[],
): T[] {
  const byUuid = new Map(list.map((item) => [item.uuid, item]));
  const ordered: T[] = [];
  for (const uuid of uuids) {
    const item = byUuid.get(uuid);
    if (item) {
      ordered.push(item);
      byUuid.delete(uuid);
    }
  }
  return [...ordered, ...list.filter((item) => byUuid.has(item.uuid))];
}
