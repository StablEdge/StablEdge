/**
 * 聊天自动贴底的纯决策逻辑（与 React / DOM 解耦，可单测）。
 *
 * 设计要点（修复"生成中自动向下失效"）：
 * - **锁定只由真实用户输入触发**（滚轮上滚 / 触摸下拉 / 上翻键），不再从
 *   `scrollTop` 的逐次差值反推"用户上滚"。流式 token、thinking / 工具卡片展开会
 *   不断改变内容高度并产生 scroll 事件，旧实现据此误判为"用户上滚"从而误锁定，
 *   表现为自动贴底失效。
 * - 滚动到接近底部即解锁；内容变矮把原阅读位置挤到底部除外。
 */

/** 视为"已在底部"的容差（px）：进入此范围即解锁自动贴底。 */
export const AUTO_SCROLL_BOTTOM_EPSILON_PX = 30;

/** 显示"回到底部"按钮的距底阈值（px）。 */
export const SCROLL_TO_BOTTOM_BTN_THRESHOLD_PX = 120;

/** 触摸下拉触发锁定的最小位移（px），过滤抖动。 */
export const TOUCH_UP_LOCK_MIN_DELTA_PX = 6;

/** 滚动容器的几何度量子集。 */
export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

/** 算作用户滚动输入的按键。 */
export const SCROLL_KEYS: ReadonlySet<string> = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** 浏览器会把超出此范围的 scrollTop 夹紧。 */
export function maxScrollTop(el: ScrollMetrics): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

/** 只滚聊天容器本身；`scrollIntoView` 会连带滚动外层 overflow:hidden 的祖先，整块面板跟着抖。 */
export function pinToBottom(el: ScrollMetrics): void {
  el.scrollTop = maxScrollTop(el);
}

/** 取一份几何度量快照（滚动容器本身就满足 ScrollMetrics，传 DOM 元素即可）。 */
export function scrollMetricsOf(el: ScrollMetrics): ScrollMetrics {
  return { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop, clientHeight: el.clientHeight };
}

/** 距底距离（px）。 */
export function distanceFromBottom(m: ScrollMetrics): number {
  return m.scrollHeight - m.scrollTop - m.clientHeight;
}

/** 是否接近底部（在容差内）。 */
export function isNearBottom(
  m: ScrollMetrics,
  epsilon: number = AUTO_SCROLL_BOTTOM_EPSILON_PX,
): boolean {
  return distanceFromBottom(m) <= epsilon;
}

/** 是否应显示"回到底部"按钮。 */
export function shouldShowScrollButton(
  m: ScrollMetrics,
  threshold: number = SCROLL_TO_BOTTOM_BTN_THRESHOLD_PX,
): boolean {
  return distanceFromBottom(m) > threshold;
}

/** 滚轮事件是否应锁定自动贴底：向上滚（deltaY<0）且当前不在底部。 */
export function shouldLockForWheel(deltaY: number, nearBottom: boolean): boolean {
  return deltaY < 0 && !nearBottom;
}

/**
 * 触摸移动是否应锁定：手指下移（`currentY - startY > 0`，即内容上滚 / 浏览历史）
 * 超过抖动阈值，且当前不在底部。
 */
export function shouldLockForTouchMove(
  deltaY: number,
  nearBottom: boolean,
  minDelta: number = TOUCH_UP_LOCK_MIN_DELTA_PX,
): boolean {
  return deltaY > minDelta && !nearBottom;
}
