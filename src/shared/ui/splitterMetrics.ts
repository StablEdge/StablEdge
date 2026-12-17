/**
 * 分隔条的几何常量与热区换算（单一来源）。
 *
 * 布局计算（`chatPaneLayout`）与渲染（`SplitterHitArea` / `PaneSplitter`）共用同一份数值，
 * 避免出现「几何按 8px 记账、视觉却是 0px」这类对不上的情况。
 */

/** 相邻分栏之间保留的视觉间距（rem）。0 = 零间距，拖拽命中区独立覆盖在边界上。 */
export const SPLITTER_GAP_REM = 0;

/** 「自己有缝」的分隔条（产物窗口）的热区总宽（rem，12px），以缝的中线对称。 */
export const SPLITTER_HIT_TARGET_REM = 0.75;

/**
 * 贴在分界线上的分隔条只占后一块（行内结束方向 / 下方）的这么厚（rem，5px）。
 *
 * 前一块贴着分界线的是它的滚动条（`--pane-scrollbar-size` 宽），手柄一像素都不伸进去，
 * 否则按住滚动条会变成拖分隔条。对话区问题导航按这 5px 让位（`index.css` 的 inline-gap）。
 */
export const SPLITTER_HIT_AFTER_REM = 0.3125;

/** 悬停时压在分界线上的品牌色短条粗细（rem，3px），不接指针。 */
export const SPLITTER_BAR_WIDTH_REM = 0.1875;

/** 悬停手柄的长度（px）；也是手柄跟随光标时的夹取边界依据。 */
export const SPLITTER_BAR_HEIGHT_PX = 36;

/** 分界线上常驻边线的粗细（px）。 */
export const SPLITTER_LINE_PX = 1;

/** 热区挂在前一块面板里面时，分界线就是这块面板的末端（右 / 下边）。 */
export const SPLITTER_BOUNDARY_AT_END = "100%";

/** 公共热区的两种摆法：贴在分界线后一侧，或填满自己占的缝。 */
export const SPLITTER_PLACEMENT = {
  AFTER: "after",
  GAP: "gap",
} as const;

export type SplitterPlacement = (typeof SPLITTER_PLACEMENT)[keyof typeof SPLITTER_PLACEMENT];

/** 热区元素上的标记：摆法与 `AFTER` 的起点 CSS，给单测和真布局取样脚本认热区用。 */
export const SPLITTER_DATA_ATTR = {
  PLACEMENT: "data-splitter-placement",
  HIT_START: "data-splitter-hit-start",
} as const;

export interface SplitterHitSpan {
  /** 热区起点相对分界线（或缝的中线）的偏移，负数表示伸进前一块。 */
  startRem: number;
  endRem: number;
}

const HALF = 2;

/** 热区相对分界线的区间；`AFTER` 起点恒为 0，即不伸进前一块。 */
export function splitterHitSpanRem(placement: SplitterPlacement): SplitterHitSpan {
  if (placement === SPLITTER_PLACEMENT.AFTER)
    return { startRem: 0, endRem: SPLITTER_HIT_AFTER_REM };
  return { startRem: -SPLITTER_HIT_TARGET_REM / HALF, endRem: SPLITTER_HIT_TARGET_REM / HALF };
}

/** `AFTER` 摆法的热区起点（CSS 长度）：分界线位置 + 区间起点。 */
export function splitterHitStartCss(boundary: string): string {
  return `calc(${boundary} + ${splitterHitSpanRem(SPLITTER_PLACEMENT.AFTER).startRem}rem)`;
}

/** `AFTER` 摆法的热区厚度（CSS 长度）。 */
export function splitterHitThicknessCss(): string {
  const span = splitterHitSpanRem(SPLITTER_PLACEMENT.AFTER);
  return `${span.endRem - span.startRem}rem`;
}
