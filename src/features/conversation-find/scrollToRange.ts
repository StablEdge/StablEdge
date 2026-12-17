/**
 * 把命中的关键词滚到视口中央：先滚内层滚动区（代码块横向滚动、展开后的气泡浮层），
 * 再滚对话列表。只滚到段落顶部的话，长回答里的关键词可能仍在视口外。
 */

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);
const OVERFLOW_EPSILON_PX = 1;

function rangeRect(range: Range): DOMRect | null {
  if (typeof range.getBoundingClientRect === "function") return range.getBoundingClientRect();
  return range.startContainer.parentElement?.getBoundingClientRect() ?? null;
}

function canScroll(element: HTMLElement): { x: boolean; y: boolean } {
  const style = getComputedStyle(element);
  return {
    x:
      SCROLLABLE_OVERFLOW.has(style.overflowX) &&
      element.scrollWidth > element.clientWidth + OVERFLOW_EPSILON_PX,
    y:
      SCROLLABLE_OVERFLOW.has(style.overflowY) &&
      element.scrollHeight > element.clientHeight + OVERFLOW_EPSILON_PX,
  };
}

function scrollBox(box: HTMLElement, top: number, left: number, behavior: ScrollBehavior) {
  if (typeof box.scrollTo === "function") {
    box.scrollTo({ top, left, behavior });
    return;
  }
  box.scrollTop = top;
  box.scrollLeft = left;
}

function centerIn(
  box: HTMLElement,
  rect: DOMRect,
  axes: { x: boolean; y: boolean },
  behavior: ScrollBehavior,
) {
  const outer = box.getBoundingClientRect();
  const top = axes.y
    ? Math.max(0, box.scrollTop + rect.top - outer.top - (box.clientHeight - rect.height) / 2)
    : box.scrollTop;
  const outside = rect.left < outer.left || rect.right > outer.right;
  const left =
    axes.x && outside
      ? Math.max(0, box.scrollLeft + rect.left - outer.left - (box.clientWidth - rect.width) / 2)
      : box.scrollLeft;
  if (top !== box.scrollTop || left !== box.scrollLeft) scrollBox(box, top, left, behavior);
}

export function scrollRangeIntoView(
  range: Range,
  container: HTMLElement,
  behavior: ScrollBehavior,
): void {
  let element = range.startContainer.parentElement;
  while (element && element !== container && container.contains(element)) {
    const axes = canScroll(element);
    const rect = rangeRect(range);
    if (rect && (axes.x || axes.y)) centerIn(element, rect, axes, "auto");
    element = element.parentElement;
  }
  const rect = rangeRect(range);
  if (rect) centerIn(container, rect, { x: false, y: true }, behavior);
}

function inside(rect: DOMRect, outer: DOMRect): boolean {
  return rect.top >= outer.top && rect.bottom <= outer.bottom;
}

/**
 * 关键词是否真的看得见：列表视口以及其间每个内层滚动区都没把它裁掉
 * （折叠展开动画结束后据此决定要不要再校正一次）。
 */
export function rangeVisibleIn(range: Range, container: HTMLElement): boolean {
  const rect = rangeRect(range);
  if (!rect) return true;
  let element = range.startContainer.parentElement;
  while (element && element !== container && container.contains(element)) {
    const axes = canScroll(element);
    if (axes.y && !inside(rect, element.getBoundingClientRect())) return false;
    element = element.parentElement;
  }
  return inside(rect, container.getBoundingClientRect());
}
