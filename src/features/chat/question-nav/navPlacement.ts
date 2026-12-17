/**
 * 问题导航浮层与悬停预览卡的定位：只做几何计算，不碰 DOM，便于单测覆盖矮窗口、长列表等边界。
 *
 * 旧实现靠 CSS 的上下 inset + `margin: auto` 居中、`max-height` 只按百分比封顶：内容高于可用带时
 * 两侧 auto margin 会解成相等的负值，面板同时向上越过标签栏、向下钻进输入框。这里按实测的
 * 容器 rect 扣掉顶部让位与输入框高度，再与视口取交集，得到真正能放下面板的那一段。
 */

/** 面板与可用带上下边缘的间距（与原 CSS `top: 8px` / `bottom: inset + 8px` 一致）。 */
export const NAV_EDGE_GAP = 8;
/** 面板与窗口上下边的最小距离：容器本身被窗口裁掉时仍不贴边。 */
export const NAV_VIEWPORT_MARGIN = 8;
/** 面板高度上限（原 CSS `max-height` 中的 420px）。 */
export const NAV_MAX_HEIGHT = 420;
/** 面板高度不超过窗口高度的这个比例（原 CSS 的 60vh）。 */
export const NAV_MAX_VIEWPORT_RATIO = 0.6;
/** 面板上下内边距，与 index.css `--question-nav-pad-block` 一致（单测校验）。 */
export const NAV_PADDING_BLOCK = 8;
/** 相邻两行的间距，与 index.css `--question-nav-row-gap` 一致（单测校验）。 */
export const NAV_ROW_GAP = 2;
/** 当前轮滚回可见区时与面板上下边的留白。 */
export const NAV_REVEAL_MARGIN = 8;
/** 预览卡与窗口上下边的最小距离。 */
export const TIP_VIEWPORT_MARGIN = 8;
/** 预览卡与窗口左右边的最小距离。 */
export const TIP_VIEWPORT_INLINE_MARGIN = 8;
/**
 * 导航展开后的宽度，与 index.css `--question-nav-expanded-width` 一致（单测校验）：
 * 悬停瞬间导航还在展开过渡中，按终态宽度定位预览卡。
 */
export const NAV_EXPANDED_WIDTH = 200;
/** 预览卡与导航展开后外缘的间距。 */
export const TIP_GAP = 8;
/** 顶部让位（产物入口 / 小窗）写在这个 CSS 变量里，由 index.css 按产物状态切换。 */
export const NAV_TOP_RESERVE_VAR = "--chat-question-nav-top-reserve";

export interface VerticalRect {
  top: number;
  bottom: number;
}

export interface NavViewport {
  height: number;
}

/** 容器内需要让出的高度：顶部让位与悬浮输入框。 */
export interface NavInsets {
  top: number;
  bottom: number;
}

export type NavPopoverDirection = "center" | "down" | "up";

export interface NavPopoverPlacement {
  /** 相对容器顶边的偏移，直接写进 `style.top`。 */
  top: number;
  maxHeight: number;
  direction: NavPopoverDirection;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** 容器扣掉让位后与视口的交集（视口坐标）：面板只能出现在这一段里。 */
export function navAvailableBand(
  containerRect: VerticalRect,
  viewport: NavViewport,
  insets: NavInsets,
): VerticalRect {
  const top = Math.max(containerRect.top + insets.top + NAV_EDGE_GAP, NAV_VIEWPORT_MARGIN);
  const bottom = Math.min(
    containerRect.bottom - insets.bottom - NAV_EDGE_GAP,
    viewport.height - NAV_VIEWPORT_MARGIN,
  );
  return { top, bottom: Math.max(top, bottom) };
}

/** 面板高度上限：可用带、固定上限与窗口比例三者取小，不为负。 */
export function computeNavMaxHeight(
  containerRect: VerticalRect,
  viewport: NavViewport,
  insets: NavInsets,
): number {
  const band = navAvailableBand(containerRect, viewport, insets);
  return Math.max(
    0,
    Math.min(band.bottom - band.top, NAV_MAX_HEIGHT, viewport.height * NAV_MAX_VIEWPORT_RATIO),
  );
}

/**
 * 只放整行的面板高度：从最后一行（打开时停在底部、当前项附近）往上逐行累加实测行高与行间距，
 * 在 maxHeight 以内能完整放下几行就放几行；结果 = 这几行高度之和 + 行间距 + frame（上下内边距与边框）。
 * 全部放得下时就是实际内容高度，不留空白。一行都放不下时退回 maxHeight，交给面板内部滚动。
 */
export function fitNavHeightToRows({
  rowHeights,
  maxHeight,
  frame,
  rowGap,
}: {
  rowHeights: readonly number[];
  maxHeight: number;
  frame: number;
  rowGap: number;
}): number {
  let height = frame;
  let fitted = 0;
  for (let idx = rowHeights.length - 1; idx >= 0; idx -= 1) {
    const next = height + rowHeights[idx] + (fitted > 0 ? rowGap : 0);
    if (next > maxHeight) break;
    height = next;
    fitted += 1;
  }
  return fitted === 0 && rowHeights.length > 0 ? maxHeight : height;
}

/**
 * 面板优先以锚点为中心；上方放不下就从锚点顶边往下展开，下方放不下就从锚点底边往上展开，
 * 最后夹回可用带。高度先按可用带封顶，超出的条目在面板内部滚动。
 */
export function computeNavPopoverPlacement(
  anchorRect: VerticalRect,
  containerRect: VerticalRect,
  viewport: NavViewport,
  { contentHeight, insets }: { contentHeight: number; insets: NavInsets },
): NavPopoverPlacement {
  const band = navAvailableBand(containerRect, viewport, insets);
  const maxHeight = computeNavMaxHeight(containerRect, viewport, insets);
  const height = Math.min(contentHeight, maxHeight);
  let direction: NavPopoverDirection = "center";
  let top = (anchorRect.top + anchorRect.bottom) / 2 - height / 2;
  if (top < band.top) {
    direction = "down";
    top = Math.max(anchorRect.top, band.top);
  }
  if (top + height > band.bottom) {
    direction = "up";
    top = Math.min(anchorRect.bottom, band.bottom) - height;
  }
  top = clamp(top, band.top, band.bottom - height);
  return { top: top - containerRect.top, maxHeight, direction };
}

/** 让 `[itemTop, itemTop + itemHeight)` 落进滚动视口所需的 scrollTop；已可见时返回 null。 */
export function computeRevealScrollTop({
  itemTop,
  itemHeight,
  scrollTop,
  clientHeight,
}: {
  itemTop: number;
  itemHeight: number;
  scrollTop: number;
  clientHeight: number;
}): number | null {
  if (itemTop < scrollTop) return Math.max(0, itemTop - NAV_REVEAL_MARGIN);
  if (itemTop + itemHeight > scrollTop + clientHeight) {
    return itemTop + itemHeight - clientHeight + NAV_REVEAL_MARGIN;
  }
  return null;
}

/**
 * 打开导航（首次挂载、悬停进入、从隐藏 / 0 尺寸恢复可见）时对准当前项的 scrollTop；不用动时为 null。
 * - 没有当前项：到底（maxScroll）；
 * - 当前项在最后一行：到底，底部不留空（对话停在最新一轮时导航随之到底）；
 * - 已完整可见：不动；否则居中，夹在 [0, maxScroll]。
 * `contentHeight` 是全部行加上下内边距的总高（navContentHeight），与 scrollHeight 一致。
 */
export function computeOpenScrollTop({
  item,
  scrollTop,
  clientHeight,
  contentHeight,
}: {
  item: { top: number; height: number } | null;
  scrollTop: number;
  clientHeight: number;
  contentHeight: number;
}): number | null {
  const maxScroll = Math.max(0, contentHeight - clientHeight);
  const toBottom = Math.abs(scrollTop - maxScroll) < 1 ? null : maxScroll;
  if (!item) return toBottom;
  const bottom = item.top + item.height;
  if (bottom + NAV_PADDING_BLOCK >= contentHeight) return toBottom;
  if (item.top >= scrollTop && bottom <= scrollTop + clientHeight) return null;
  const centered = Math.round(item.top + item.height / 2 - clientHeight / 2);
  return clamp(centered, 0, maxScroll);
}

/** 预览卡顶边（视口坐标）：以悬停条目为中心，夹在窗口上下边之内；比窗口还高时贴顶。 */
export function computeTipTop(
  anchorRect: VerticalRect,
  tipHeight: number,
  viewport: NavViewport,
): number {
  const centered = (anchorRect.top + anchorRect.bottom) / 2 - tipHeight / 2;
  const maxTop = viewport.height - TIP_VIEWPORT_MARGIN - tipHeight;
  return Math.max(TIP_VIEWPORT_MARGIN, Math.min(centered, maxTop));
}

/**
 * 预览卡在行内方向上距窗口起始边的偏移（LTR 即 `left`，RTL 即 `right`）。
 * 导航贴在行内起始侧、向结束侧展开，卡片放在展开后外缘再空 TIP_GAP 处；窗口太窄时
 * 往回夹，宁可盖住导航一截也不越出窗口。
 */
export function computeTipInlineStart(
  navInlineStart: number,
  tipWidth: number,
  viewportWidth: number,
): number {
  const preferred = navInlineStart + NAV_EXPANDED_WIDTH + TIP_GAP;
  const maxStart = viewportWidth - TIP_VIEWPORT_INLINE_MARGIN - tipWidth;
  return Math.max(TIP_VIEWPORT_INLINE_MARGIN, Math.min(preferred, maxStart));
}
