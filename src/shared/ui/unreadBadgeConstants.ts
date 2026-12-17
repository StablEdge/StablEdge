/**
 * 计数角标的共用常量（设计稿 11-12「计数角标统一」）：全应用的数字角标只有这一种外形，
 * 入口之间只靠颜色（tone）和挂法（placement）区分。
 */

/** 角标最大展示数字，超出显示为 `99+`（设计稿 11-03 定稿，各入口共用）。 */
export const UNREAD_BADGE_MAX = 99;

/** 外形：高 16、最小宽 16（一位数是正圆、多位数是胶囊），11px / 500，等宽数字，一律白字。 */
export const UNREAD_BADGE_BASE_CLASS =
  "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-micro font-medium tabular-nums text-on-badge";

/**
 * 数字自成一块，按字形（大写字母高度到基线）裁掉行框上下的空白，再由外层居中。
 * 中文字体的行框上下不对称，只按行高居中时数字会偏上约 1px；text-box 只对块容器生效，
 * 所以不能直接写在外层的 inline-flex 上。
 */
export const UNREAD_BADGE_DIGITS_CLASS = "block leading-none [text-box:trim-both_cap_alphabetic]";

/**
 * 颜色按「要不要你动手」分三档，只用角标专用 token（`--badge-*`，白字明暗都 ≥ 4.5:1）：
 * 红 = 有人找你（消息）；黄 = 等你处理（待办、待答问题、定时里需要你处理）；灰 = 只是个数。
 * 蓝色不用来做数字：蓝点已经表示「有新回复」，选中态也是蓝。
 */
export const UNREAD_BADGE_TONE = {
  DANGER: "bg-badge-danger",
  WARNING: "bg-badge-warning",
  NEUTRAL: "bg-badge-neutral",
} as const;
export type UnreadBadgeTone = (typeof UNREAD_BADGE_TONE)[keyof typeof UNREAD_BADGE_TONE];

/**
 * 挂法：
 * - ICON：只有图标的入口（收起的侧栏、图标按钮），左缘压进图标右上角 6px、往外长，
 *   多位数不会盖住图标；宿主用 `UNREAD_BADGE_ICON_HOST_CLASS` 包住图标和角标。宿主底色是实色时
 *   再加 `UNREAD_BADGE_RING_CLASS` + 一个同底色的 `ring-*`，留出 2px 缝和图标分开。
 * - INLINE：跟在文字后面（标题栏按钮的文字后、展开侧栏 / 列表的行尾），在行的高亮框里面。
 * - DOT：不是数字的状态点（远端控制断开），挂在图标右上角。
 */
export const UNREAD_BADGE_PLACEMENT = {
  ICON: "absolute left-full -top-2 -ml-1.5",
  INLINE: "ml-auto",
  DOT: "absolute -right-1 -top-1",
} as const;
export type UnreadBadgePlacement =
  (typeof UNREAD_BADGE_PLACEMENT)[keyof typeof UNREAD_BADGE_PLACEMENT];

/** ICON 挂法的定位基准：只包住图标，角标才跟着图标走，而不是挂在整行或整个按钮的角上。 */
export const UNREAD_BADGE_ICON_HOST_CLASS = "relative flex shrink-0";

/** ICON 挂法的 2px 留缝；颜色由宿主给（如 `ring-surface`），跟着宿主底色走。 */
export const UNREAD_BADGE_RING_CLASS = "ring-2";
