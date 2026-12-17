/**
 * 停靠胶囊的纯布局：排序分行、整行等分、悬停伸缩（layoutRow / placeGroup）、按可见宽度截断（fit）、
 * 泡泡定位在 bubblePlacement.ts。算法照搬定稿演示 `chips.js` / `chips-app.js`，交互说明 §1、§3、§4。
 */
import {
  DOCK_CHIP_ACTION_GAP,
  DOCK_CHIP_GAP,
  DOCK_CHIP_HEIGHT,
  DOCK_CHIP_ICON_GAP,
  DOCK_CHIP_ICON_ONLY_MIN,
  DOCK_CHIP_ICON_SIZE,
  DOCK_CHIP_PAD,
  DOCK_CHIP_PRIORITY,
  DOCK_CHIP_SECONDARY_MIN,
  DOCK_CHIP_STACK_MIN,
  DOCK_CHIP_STACK_PEEK,
  DOCK_CHIP_Z_OPEN,
  DOCK_CHIPS_PER_ROW,
  DOCK_LAYOUT_EPSILON,
  DOCK_MAX_ROWS,
  type DockChipKind,
} from "./constants";

/** 一个胶囊量出来的各段宽度（px）。第一段是标题；action 是快捷操作区的总宽，没有为 0。 */
export interface DockChipMetrics {
  segments: readonly number[];
  secondary: readonly boolean[];
  action: number;
}

export interface DockChipPlacement {
  left: number;
  width: number;
  /** 叠压时被后一张盖住，只露出这么宽。 */
  visible: number;
  hovered: boolean;
  stacked: boolean;
}

export interface DockChipFit {
  /** 每段是否整段藏起。 */
  cut: readonly boolean[];
  showAction: boolean;
  /** 有段被右端截住：加渐隐遮罩。 */
  clip: boolean;
  iconOnly: boolean;
  /** 露出快捷操作时内容区的上限宽度。 */
  mainMaxWidth: number | null;
}

export interface DockEntry {
  kind: DockChipKind;
  /** 首次出现的序号。 */
  order: number;
  metrics: DockChipMetrics;
  /** 只占停靠条高度、不占行内位置（待确认答完后隐身等下一轮）。 */
  reserved?: boolean;
}

export interface DockChipSlot extends DockChipPlacement {
  top: number;
  zIndex: number;
  /** 同行有胶囊被悬停时，其余胶囊描一圈对话区底色。 */
  outlined: boolean;
}

export interface DockLayout {
  height: number;
  slots: Partial<Record<DockChipKind, DockChipSlot>>;
}

export const EMPTY_METRICS: DockChipMetrics = { segments: [], secondary: [], action: 0 };

/** 占位胶囊的位置：缩在左上角、宽 0。它本身隐身且不接收指针，只是不再挤占别人的列。 */
const RESERVED_SLOT: DockChipSlot = {
  left: 0,
  width: 0,
  visible: 0,
  hovered: false,
  stacked: false,
  top: 0,
  zIndex: 0,
  outlined: false,
};

/** 没量到尺寸（jsdom、首帧）时全部露出。 */
export const FIT_ALL: DockChipFit = {
  cut: [],
  showAction: true,
  clip: false,
  iconOnly: false,
  mainMaxWidth: null,
};

/** 内边距 + 图标 + 图标后间距。 */
const CHROME = DOCK_CHIP_PAD * 2 + DOCK_CHIP_ICON_SIZE + DOCK_CHIP_ICON_GAP;

export function isMeasured(metrics: DockChipMetrics): boolean {
  return metrics.segments.length > 0 && metrics.segments[0] > 0;
}

function segmentsWidth(metrics: DockChipMetrics, coreOnly: boolean): number {
  return metrics.segments.reduce((sum, width, index) => {
    if (coreOnly && metrics.secondary[index]) return sum;
    return sum + width + (index > 0 ? DOCK_CHIP_ICON_GAP : 0);
  }, 0);
}

/** 内容全部露出时的宽度。 */
export function fullWidth(metrics: DockChipMetrics): number {
  const action = metrics.action > 0 ? DOCK_CHIP_ACTION_GAP + metrics.action : 0;
  return CHROME + segmentsWidth(metrics, false) + action;
}

/** 图标 + 完整标题 + 内边距。 */
export function titleWidth(metrics: DockChipMetrics): number {
  return CHROME + (metrics.segments[0] ?? 0);
}

/** 静止宽：(行宽 − (k − 1) × 间距) / k。 */
export function restWidth(rowWidth: number, count: number): number {
  return (rowWidth - (count - 1) * DOCK_CHIP_GAP) / count;
}

export function sortDockEntries<T extends Pick<DockEntry, "kind" | "order">>(
  entries: readonly T[],
): T[] {
  return [...entries].sort(
    (a, b) => DOCK_CHIP_PRIORITY[a.kind] - DOCK_CHIP_PRIORITY[b.kind] || a.order - b.order,
  );
}

/** 每 4 个一行，上面的行先排满，余数放最后一行。 */
export function chunkDockRows<T>(list: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < list.length && rows.length < DOCK_MAX_ROWS; i += DOCK_CHIPS_PER_ROW) {
    rows.push(list.slice(i, i + DOCK_CHIPS_PER_ROW));
  }
  return rows;
}

export function dockHeight(rows: number): number {
  return rows > 0 ? rows * DOCK_CHIP_HEIGHT + (rows - 1) * DOCK_CHIP_GAP : 0;
}

/** 一侧 n 个全部叠成只露图标时占的宽度。 */
function stackedSide(count: number): number {
  return count > 0 ? DOCK_CHIP_STACK_MIN + (count - 1) * DOCK_CHIP_STACK_PEEK : 0;
}

function reserve(count: number): number {
  return count > 0 ? stackedSide(count) + DOCK_CHIP_GAP : 0;
}

function rest(left: number, width: number): DockChipPlacement {
  return { left, width, visible: width, hovered: false, stacked: false };
}

/**
 * 让位：原位放得下就不动；否则等分收窄（仍放得下各自的完整标题）；再不够就叠压，
 * 每张错开 PEEK，后面的盖住前面的。
 */
function placeGroup(
  metrics: readonly DockChipMetrics[],
  out: DockChipPlacement[],
  from: number,
  to: number,
  start: number,
  end: number,
  cw: number,
): void {
  const n = to - from;
  if (n <= 0) return;
  const span = end - start;
  const restLeft = (j: number) => (from + j) * (cw + DOCK_CHIP_GAP);
  if (
    restLeft(0) >= start - DOCK_LAYOUT_EPSILON &&
    restLeft(n - 1) + cw <= end + DOCK_LAYOUT_EPSILON
  ) {
    for (let j = 0; j < n; j++) out[from + j] = rest(restLeft(j), cw);
    return;
  }
  const narrowed = (span - (n - 1) * DOCK_CHIP_GAP) / n;
  const need = Math.max(...metrics.slice(from, to).map(titleWidth));
  if (narrowed >= need) {
    for (let j = 0; j < n; j++)
      out[from + j] = rest(start + j * (narrowed + DOCK_CHIP_GAP), narrowed);
    return;
  }
  const width = Math.min(cw, Math.max(DOCK_CHIP_STACK_MIN, span - (n - 1) * DOCK_CHIP_STACK_PEEK));
  const step = n > 1 ? (span - width) / (n - 1) : 0;
  for (let j = 0; j < n; j++) {
    const last = j === n - 1;
    out[from + j] = {
      left: start + j * step,
      width,
      visible: last ? width : step,
      hovered: false,
      stacked: n > 1,
    };
  }
}

/** 一行的位置：静止时等分；hovered ≥ 0 时把它拉长到放得下全部内容，其余让位。 */
export function layoutRow(
  rowWidth: number,
  metrics: readonly DockChipMetrics[],
  hovered: number,
): DockChipPlacement[] {
  const k = metrics.length;
  const cw = restWidth(rowWidth, k);
  const out = metrics.map((_m, i) => rest(i * (cw + DOCK_CHIP_GAP), cw));
  if (hovered < 0 || hovered >= k) return out;
  const a = hovered;
  const b = k - 1 - hovered;
  // 上限是同行其他胶囊全部叠成只露图标后剩下的宽度。
  const target = Math.max(
    cw,
    Math.min(fullWidth(metrics[hovered]), rowWidth - reserve(a) - reserve(b)),
  );
  // 两侧按个数均分剩余宽度，但每侧不少于全部叠压时的宽度，防止溢出行尾。
  const remain = rowWidth - target - (a ? DOCK_CHIP_GAP : 0) - (b ? DOCK_CHIP_GAP : 0);
  const per = remain / Math.max(1, a + b);
  let leftSide = per * a;
  if (b && remain - leftSide < stackedSide(b)) leftSide = remain - stackedSide(b);
  if (a && leftSide < stackedSide(a)) leftSide = stackedSide(a);
  const left = target <= cw ? hovered * (cw + DOCK_CHIP_GAP) : a ? leftSide + DOCK_CHIP_GAP : 0;
  out[hovered] = { left, width: target, visible: target, hovered: true, stacked: false };
  placeGroup(metrics, out, 0, a, 0, left - DOCK_CHIP_GAP, cw);
  placeGroup(metrics, out, hovered + 1, k, left + target + DOCK_CHIP_GAP, rowWidth, cw);
  return out;
}

/** 截断规则 §3：标题永远在；短段整段显隐；次要文字可半截；按钮优先于次要文字；太窄只留图标。 */
export function fitChip(metrics: DockChipMetrics, visible: number): DockChipFit {
  if (!isMeasured(metrics)) return FIT_ALL;
  const avail = visible - CHROME;
  const showAction =
    metrics.action > 0 &&
    segmentsWidth(metrics, true) + DOCK_CHIP_ACTION_GAP + metrics.action <=
      avail + DOCK_LAYOUT_EPSILON;
  const limit = showAction ? avail - metrics.action - DOCK_CHIP_ACTION_GAP : avail;
  let cum = 0;
  let clip = false;
  const cut = metrics.segments.map((width, index) => {
    const start = cum + (index > 0 ? DOCK_CHIP_ICON_GAP : 0);
    cum = start + width;
    const overflow = cum > limit + DOCK_LAYOUT_EPSILON;
    const soft = metrics.secondary[index] === true && start + DOCK_CHIP_SECONDARY_MIN <= limit;
    const hidden = index > 0 && overflow && !soft;
    if (!hidden && overflow) clip = true;
    return hidden;
  });
  return {
    cut,
    showAction,
    clip,
    iconOnly: avail < Math.min(metrics.segments[0], DOCK_CHIP_ICON_ONLY_MIN),
    mainMaxWidth: showAction ? limit : null,
  };
}

/**
 * 整个停靠条：排序 → 分行 → 每行布局；active 是被悬停或泡泡打开的那个。
 * 占位胶囊不参与分行，其余胶囊从左边重新等分；高度仍按算上它时的行数，输入区不跳。
 */
export function computeDockLayout(
  width: number,
  entries: readonly DockEntry[],
  active: DockChipKind | null,
  open: DockChipKind | null,
): DockLayout {
  const sorted = sortDockEntries(entries);
  const rows = chunkDockRows(sorted.filter((entry) => !entry.reserved));
  const heldRows = chunkDockRows(sorted).length;
  const slots: DockLayout["slots"] = {};
  for (const entry of sorted) if (entry.reserved) slots[entry.kind] = RESERVED_SLOT;
  rows.forEach((row, rowIndex) => {
    const hovered = row.findIndex((entry) => entry.kind === active);
    const placements = layoutRow(
      width,
      row.map((entry) => entry.metrics),
      hovered,
    );
    row.forEach((entry, i) => {
      const placement = placements[i];
      slots[entry.kind] = {
        ...placement,
        top: rowIndex * (DOCK_CHIP_HEIGHT + DOCK_CHIP_GAP),
        zIndex: entry.kind === open ? DOCK_CHIP_Z_OPEN : placement.hovered ? row.length + 1 : i + 1,
        outlined: hovered >= 0 && !placement.hovered,
      };
    });
  });
  return { height: dockHeight(Math.max(rows.length, heldRows)), slots };
}
