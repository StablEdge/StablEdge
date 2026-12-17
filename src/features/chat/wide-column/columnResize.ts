/**
 * 对话区两侧拖动手柄的宽度计算（纯函数，组件见 ChatColumnResizeHandles）。
 *
 * 列宽居中：拖动任一侧边缘 dx，两侧对称变化，列宽变 2·dx。结果夹到
 * [自定义下限, min(自定义上限, 对话栏可用宽度)]，可用宽度与 index.css 的列宽同口径
 * （容器宽 − 两侧内边距 − 问题导航让位）。
 */
import {
  CHAT_COLUMN_CUSTOM_MIN_PX,
  clampChatColumnCustomWidth,
} from "../../../shared/theme/chatLayout";
import { CHAT_COLUMN_INLINE_PAD_REM, CHAT_NAV_GUTTER_PX } from "./constants";

/** 手柄在列的哪一侧（物理方向：列始终居中，RTL 下也按屏幕左右算）。 */
export type ChatColumnEdge = "left" | "right";
export const CHAT_COLUMN_EDGES: readonly ChatColumnEdge[] = ["left", "right"];

/** 键盘调宽每次的步长（px，列宽变化量，两侧各一半）。 */
export const CHAT_COLUMN_RESIZE_KEY_STEP_PX = 32;

/** 读不到根字号（jsdom 等）时按浏览器默认根字号算 rem。 */
export const FALLBACK_ROOT_FONT_PX = 16;

/** 滚轮按行计量（deltaMode = 1）时一行折多少 px，与问题导航、缩放快捷键同口径。 */
export const WHEEL_LINE_PX = 16;
const WHEEL_DELTA_MODE_LINE = 1;
const WHEEL_DELTA_MODE_PAGE = 2;

/** 滚轮增量折成 px 的倍数：像素模式 1，按行 16，按页取滚动容器可视高度。 */
export function wheelDeltaScale(deltaMode: number, pagePx: number): number {
  if (deltaMode === WHEEL_DELTA_MODE_LINE) return WHEEL_LINE_PX;
  if (deltaMode === WHEEL_DELTA_MODE_PAGE) return pagePx;
  return 1;
}

const KEY_ARROW_LEFT = "ArrowLeft";
const KEY_ARROW_RIGHT = "ArrowRight";
const KEY_HOME = "Home";
const KEY_END = "End";

/** 往右拖时列变宽的那一侧记 +1，左侧手柄往左拖变宽，记 −1。 */
function edgeSign(edge: ChatColumnEdge): number {
  return edge === "right" ? 1 : -1;
}

/** 对话栏可用宽度（px）：容器宽减两侧内边距（rem 随字号）与问题导航让位。 */
export function chatColumnAvailPx(
  containerPx: number,
  rootFontPx: number,
  navGutter: boolean,
): number {
  const fontPx = rootFontPx > 0 ? rootFontPx : FALLBACK_ROOT_FONT_PX;
  const gutterPx = navGutter ? CHAT_NAV_GUTTER_PX : 0;
  return containerPx - 2 * (CHAT_COLUMN_INLINE_PAD_REM * fontPx + gutterPx);
}

/** 拖动中的列宽：起始列宽 + 2 × 指针位移（按手柄所在侧取符号），再夹取。 */
export function chatColumnDragWidth(
  startWidth: number,
  startX: number,
  x: number,
  edge: ChatColumnEdge,
  availPx: number,
): number {
  const delta = (x - startX) * edgeSign(edge);
  return clampChatColumnCustomWidth(startWidth + 2 * delta, availPx);
}

/** 列宽到了上限 / 下限（宽度标签加「最大」「最小」）；两者都不是为 null。 */
export type ChatColumnLimit = "max" | "min" | null;

/** 上限取 min(自定义上限, 可用宽度)，与拖动 / 键盘调宽的夹取同口径。 */
export function chatColumnWidthLimit(width: number, availPx: number): ChatColumnLimit {
  if (width >= clampChatColumnCustomWidth(Number.POSITIVE_INFINITY, availPx)) return "max";
  if (width <= CHAT_COLUMN_CUSTOM_MIN_PX) return "min";
  return null;
}

/**
 * 键盘调宽：←/→ 把这一侧边缘往对应方向挪一步（列宽变 ±步长），Home 到下限、End 到可用宽度。
 * 不是这几个键时返回 null。
 */
export function chatColumnKeyWidth(
  key: string,
  edge: ChatColumnEdge,
  currentWidth: number,
  availPx: number,
): number | null {
  if (key === KEY_HOME) return clampChatColumnCustomWidth(CHAT_COLUMN_CUSTOM_MIN_PX, availPx);
  if (key === KEY_END) return clampChatColumnCustomWidth(availPx, availPx);
  const direction = key === KEY_ARROW_RIGHT ? 1 : key === KEY_ARROW_LEFT ? -1 : 0;
  if (direction === 0) return null;
  const next = currentWidth + direction * edgeSign(edge) * CHAT_COLUMN_RESIZE_KEY_STEP_PX;
  return clampChatColumnCustomWidth(next, availPx);
}
