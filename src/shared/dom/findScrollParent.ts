/** 向上找到最近的可滚动祖先（overflow-y: auto | scroll）。 */
export function findScrollParent(element: Element | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}
