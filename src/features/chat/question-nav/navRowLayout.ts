/**
 * 虚拟列表的几何：每行的固定高度、前缀和（随行模型一次性建好，不随当前项重建）、
 * 当前项所在行的位置、可视窗口与上下占位高度。坐标与导航的 scrollTop 同一参照系
 * （从内边距盒顶边算起，第一行顶边 = NAV_PADDING_BLOCK）。
 */
import { NAV_PADDING_BLOCK, NAV_ROW_GAP } from "./navPlacement";
import { NAV_ROW_KIND, type NavRow } from "./navRows";
import { NAV_ROW_HEIGHT } from "./navVirtualConstants";

export interface NavRowLayout {
  rows: readonly NavRow[];
  heights: readonly number[];
  /** `offsets[i]` = 前 i 行的高度与行间距之和；长度 rows.length + 1。 */
  offsets: readonly number[];
  /** 问题序号 → 它在导航里落在哪一行（收起的组里的问题落在组行上）。 */
  rowOfQuestion: readonly number[];
}

export interface NavWindow {
  start: number;
  end: number;
}

const ROW_HEIGHT_BY_KIND: Record<NavRow["kind"], number> = {
  [NAV_ROW_KIND.QUESTION]: NAV_ROW_HEIGHT.QUESTION,
  [NAV_ROW_KIND.SOURCE]: NAV_ROW_HEIGHT.SOURCE,
  [NAV_ROW_KIND.SWITCH]: NAV_ROW_HEIGHT.SWITCH,
  [NAV_ROW_KIND.GROUP]: NAV_ROW_HEIGHT.GROUP,
};

export function buildNavRowLayout(rows: readonly NavRow[], questionCount: number): NavRowLayout {
  const heights = new Array<number>(rows.length);
  const offsets = new Array<number>(rows.length + 1);
  const rowOfQuestion = new Array<number>(questionCount).fill(-1);
  offsets[0] = 0;
  rows.forEach((row, index) => {
    heights[index] = ROW_HEIGHT_BY_KIND[row.kind];
    offsets[index + 1] = offsets[index] + heights[index] + NAV_ROW_GAP;
    if (row.kind === NAV_ROW_KIND.GROUP) {
      // 展开的组：组内各行随后各自覆盖成自己的行。
      for (let idx = row.run.first; idx <= row.run.last; idx += 1) rowOfQuestion[idx] = index;
    } else if (row.kind !== NAV_ROW_KIND.SWITCH) {
      rowOfQuestion[row.idx] = index;
    }
  });
  return { rows, heights, offsets, rowOfQuestion };
}

/** 第 idx 条问题所在行的顶边与高度（滚动坐标）；序号越界时为 null。 */
export function navItemBox(
  layout: NavRowLayout,
  idx: number,
): { top: number; height: number } | null {
  const row = layout.rowOfQuestion[idx];
  if (row === undefined || row < 0) return null;
  return { top: NAV_PADDING_BLOCK + layout.offsets[row], height: layout.heights[row] };
}

/** 组行（按组首问题 id）的顶边（滚动坐标）；布局里没有这个组时为 null。 */
export function groupRowTop(layout: NavRowLayout, groupId: string): number | null {
  const index = layout.rows.findIndex(
    (row) => row.kind === NAV_ROW_KIND.GROUP && row.run.id === groupId,
  );
  return index < 0 ? null : NAV_PADDING_BLOCK + layout.offsets[index];
}

/**
 * 让一行在可视区里保持原来的位置（距可视区顶 `viewTop`）所需的 scrollTop，夹在
 * [0, contentHeight - clientHeight] 内：组展开 / 收起后被点的组行不从光标下移走。
 */
export function pinnedScrollTop(
  rowTop: number,
  viewTop: number,
  contentHeight: number,
  clientHeight: number,
): number {
  const maxScrollTop = Math.max(0, contentHeight - clientHeight);
  return Math.min(maxScrollTop, Math.max(0, rowTop - viewTop));
}

/** 全部行加上下内边距的总高（滚动坐标里的 scrollHeight）。 */
export function navContentHeight(layout: NavRowLayout): number {
  const count = layout.heights.length;
  return 2 * NAV_PADDING_BLOCK + (count > 0 ? layout.offsets[count] - NAV_ROW_GAP : 0);
}

/**
 * 窗口 [start, end) 里的行是否盖住以 scrollTop 起算、高 viewport 的可视区（到头 / 到尾的一侧
 * 不必盖）。程序化滚动的目标已被当前窗口盖住时直接滚，不必先换窗口。
 */
export function navWindowCovers(
  layout: NavRowLayout,
  range: NavWindow,
  scrollTop: number,
  viewport: number,
): boolean {
  const count = layout.heights.length;
  if (range.end > count || range.start > range.end) return false;
  const top = Math.max(0, scrollTop) - NAV_PADDING_BLOCK;
  const startOk = range.start === 0 || layout.offsets[range.start] <= top;
  const endOk = range.end === count || layout.offsets[range.end] - NAV_ROW_GAP >= top + viewport;
  return startOk && endOk;
}

/** 第一个满足 `offsets[i] >= value` 的 i（offsets 单调递增）。 */
function lowerBound(offsets: readonly number[], value: number): number {
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 与 `[scrollTop, scrollTop + viewport)` 相交的行，上下各加 overscan 行；结果为 [start, end)。 */
export function computeNavWindow(
  layout: NavRowLayout,
  scrollTop: number,
  viewport: number,
  overscan: number,
): NavWindow {
  const count = layout.heights.length;
  if (count === 0) return { start: 0, end: 0 };
  const top = Math.max(0, scrollTop) - NAV_PADDING_BLOCK;
  const bottom = top + viewport;
  // 第 i 行底边 = offsets[i + 1] - gap：第一条底边越过 top 的行。
  const first = Math.min(count - 1, Math.max(0, lowerBound(layout.offsets, top + NAV_ROW_GAP) - 1));
  // 顶边 offsets[i] 在 bottom 之前的最后一行。
  const last = Math.min(count - 1, Math.max(first, lowerBound(layout.offsets, bottom) - 1));
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(count, last + 1 + overscan),
  };
}

/**
 * 窗口之外的行用上下两个占位块撑开：占位块与相邻行之间还隔一道 flex 行间距，
 * 所以占位高度 = 被省略的行高与间距之和再减一道间距，滚动高度与全量渲染时一致。
 */
export function navSpacers(
  layout: NavRowLayout,
  range: NavWindow,
): NavWindow & { before: number; after: number } {
  const count = layout.heights.length;
  const start = Math.min(range.start, count);
  const end = Math.min(Math.max(range.end, start), count);
  const before = start > 0 ? layout.offsets[start] - NAV_ROW_GAP : 0;
  const after = end < count ? layout.offsets[count] - layout.offsets[end] - NAV_ROW_GAP : 0;
  return { start, end, before, after };
}
