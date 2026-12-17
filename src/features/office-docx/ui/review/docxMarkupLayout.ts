/**
 * 页边标记区的纯布局：批注气泡按锚点 Y 对齐并互相避让，变更竖线合并重叠区间。
 * 坐标都是页面未缩放 px（相对页面盒顶）。
 */

export interface BubbleLayoutItem {
  id: string;
  anchorTop: number;
  height: number;
}

export interface BubbleLayoutOptions {
  gap: number;
  /** 气泡最小 top（页顶）。 */
  minTop?: number;
  /** 气泡底边的下限（页底）：排到它以下的气泡往上回推，不画到下一页的批注栏里。不给 = 不限。 */
  maxBottom?: number;
  /** 被选中的气泡尽量贴齐自己的锚点，其余气泡上下让位（Word 的行为）。 */
  activeId?: string | null;
}

function placeDownward(items: BubbleLayoutItem[], startTop: number, gap: number): number[] {
  const tops: number[] = [];
  let cursor = startTop;
  for (const item of items) {
    const top = Math.max(item.anchorTop, cursor);
    tops.push(top);
    cursor = top + item.height + gap;
  }
  return tops;
}

/**
 * 排到 maxBottom 以下的气泡自下而上回推（原地改 tops）：最后一个贴住页底，前面的依次让位，让到不再相碰为止。
 * 整列比页面还高时从页顶顺排，多出的部分留在页底以下（批注栏自己滚动）。
 */
function fitAboveBottom(
  items: BubbleLayoutItem[],
  tops: number[],
  bounds: { gap: number; minTop: number; maxBottom: number },
): void {
  let limit = bounds.maxBottom;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const top = Math.min(tops[i]!, limit - items[i]!.height);
    if (top === tops[i]) return;
    tops[i] = top;
    limit = top - bounds.gap;
  }
  if (items.length === 0 || tops[0]! >= bounds.minTop) return;
  const fromTop = items.map((item) => ({ ...item, anchorTop: bounds.minTop }));
  placeDownward(fromTop, bounds.minTop, bounds.gap).forEach((top, i) => (tops[i] = top));
}

/**
 * 返回每个气泡的 top。默认自上而下贪心：top = max(锚点, 上一个底 + gap)。
 * 指定 activeId 时先把它钉在锚点，之前的气泡向上让位；上方空间不够再整体向下顺延。
 * 给了 maxBottom 时最后再把越过页底的气泡回推（见 fitAboveBottom）。
 */
export function layoutBubbles(
  items: readonly BubbleLayoutItem[],
  options: BubbleLayoutOptions,
): Map<string, number> {
  const { gap, minTop = 0, maxBottom = Number.POSITIVE_INFINITY, activeId = null } = options;
  const sorted = items
    .map((item, order) => ({ item, order }))
    .sort((a, b) => a.item.anchorTop - b.item.anchorTop || a.order - b.order)
    .map(({ item }) => ({ ...item, anchorTop: Math.max(minTop, item.anchorTop) }));
  const activeIndex = activeId ? sorted.findIndex((item) => item.id === activeId) : -1;
  const tops =
    activeIndex < 0
      ? placeDownward(sorted, minTop, gap)
      : placeAroundActive(sorted, activeIndex, minTop, gap);
  fitAboveBottom(sorted, tops, { gap, minTop, maxBottom });
  return new Map(sorted.map((item, i) => [item.id, tops[i]!]));
}

function placeAroundActive(
  sorted: BubbleLayoutItem[],
  activeIndex: number,
  minTop: number,
  gap: number,
): number[] {
  const before = sorted.slice(0, activeIndex);
  const active = sorted[activeIndex]!;
  const tops: number[] = new Array<number>(before.length);
  let nextTop = active.anchorTop;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const item = before[i]!;
    tops[i] = Math.min(item.anchorTop, nextTop - gap - item.height);
    nextTop = tops[i]!;
  }
  let activeTop = active.anchorTop;
  if (before.length > 0 && tops[0]! < minTop) {
    // 上方放不下：前面的气泡从页顶顺排，选中的气泡跟在后面。
    const down = placeDownward(before, minTop, gap);
    down.forEach((top, i) => (tops[i] = top));
    const last = before[before.length - 1]!;
    activeTop = Math.max(activeTop, down[down.length - 1]! + last.height + gap);
  }
  const after = sorted.slice(activeIndex + 1);
  return [...tops, activeTop, ...placeDownward(after, activeTop + active.height + gap, gap)];
}

export interface ChangeBar {
  top: number;
  height: number;
}

export interface LineSpan {
  top: number;
  bottom: number;
}

/**
 * 段落里有改动的那几行的纵向区间（WPS 的变更竖线只标改动的行，不标整段）。
 * lines：段落各行的字形区间（已按行归并、自上而下）；marks：修订标记（插入 / 删除 / 格式修订的文字、
 * 段落标记）每个行内片段的区间；box：段落盒。三者同一坐标系。
 * 一行的上下沿取相邻两行字形间隙的中点（首行到段落顶、末行到段落底），连续几行的竖线能接成一条。
 */
export function changedLineSpans(
  lines: readonly LineSpan[],
  marks: readonly LineSpan[],
  box: LineSpan,
): LineSpan[] {
  const bands = lines.map((line, i) => ({
    top: i === 0 ? box.top : (lines[i - 1]!.bottom + line.top) / 2,
    bottom: i === lines.length - 1 ? box.bottom : (line.bottom + lines[i + 1]!.top) / 2,
  }));
  const changed = new Set<number>();
  for (const mark of marks) {
    const mid = (mark.top + mark.bottom) / 2;
    const index = bands.findIndex((band) => mid >= band.top && mid < band.bottom);
    if (index >= 0) changed.add(index);
  }
  return bands.filter((_, index) => changed.has(index));
}

/** 合并重叠或相接的竖线区间（同一行里可能有段落和单元格两层标记）。 */
export function mergeChangeBars(bars: readonly ChangeBar[]): ChangeBar[] {
  const sorted = bars.filter((bar) => bar.height > 0).sort((a, b) => a.top - b.top);
  const merged: ChangeBar[] = [];
  for (const bar of sorted) {
    const last = merged[merged.length - 1];
    if (last && bar.top <= last.top + last.height) {
      last.height = Math.max(last.height, bar.top + bar.height - last.top);
    } else {
      merged.push({ ...bar });
    }
  }
  return merged;
}
