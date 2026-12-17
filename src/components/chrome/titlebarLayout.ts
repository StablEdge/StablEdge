/**
 * 标题栏三段布局（纯 CSS，不测量、不监听 resize）。
 *
 * 左右两列 `minmax(max-content, 1fr)`：空间充足时两侧等分，中间列落在窗口正中；
 * 某一侧按钮更多时它守住自己的内容宽度，另一侧吃掉剩余空间，中间列随之偏向
 * 空的一侧，始终夹在两组按钮之间。中间列再不够时在上下限之间收窄。
 * 窗口变宽后两侧重新等分，搜索框自然归正。
 */
/** 标题栏高度（与窗口按钮同高）。 */
export const TITLEBAR_HEIGHT_CLASS = "h-9";
/** 全屏浮层从标题栏下方开始，露出最小化 / 最大化 / 关闭按钮；与 `TITLEBAR_HEIGHT_CLASS` 同值。 */
export const TITLEBAR_OFFSET_TOP_CLASS = "top-9";

export const TITLEBAR_GRID_CLASS =
  "grid grid-cols-[minmax(max-content,1fr)_minmax(11rem,24rem)_minmax(max-content,1fr)] gap-2";
export const TITLEBAR_LEFT_CELL_CLASS = "flex min-w-0 items-center";
/** 容器查询用：搜索框据此在窄宽度下隐藏快捷键提示。 */
export const TITLEBAR_CENTER_CELL_CLASS = "@container flex min-w-0 items-center justify-center";
export const TITLEBAR_RIGHT_CELL_CLASS = "flex items-center justify-self-end";
