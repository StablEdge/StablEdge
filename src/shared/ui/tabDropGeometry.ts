/**
 * 标签栏拖拽的命中几何：落点在哪条标签栏、插到哪个标签前后、是否落在「合并」中区。
 * 纯 DOM 读取，无状态，便于单测。
 */

export type TabReorderPlacement = "before" | "after";

/** 标签上的三分区：左右两侧按排序处理，中间为合并区。 */
export type TabDropZone = TabReorderPlacement | "merge";

/** 合并区占标签宽度的比例（居中）；两侧各留 (1-ratio)/2 走排序。 */
export const TAB_MERGE_CENTER_RATIO = 0.5;
/** 指针在合并区停留满这么久才判为合并，避免拖过时误触。 */
export const TAB_MERGE_HOVER_MS = 300;

/** 插入线距标签上下边缘的内缩。 */
const INSERT_LINE_INSET_PX = 4;

export interface TabInsertTarget {
  /** null 表示追加到该栏空白末尾。 */
  id: string | null;
  barId: string;
  placement: TabReorderPlacement;
  line: { x: number; top: number; bottom: number };
}

export interface TabHit {
  target: TabInsertTarget;
  /** 指针正压在某个标签上时的分区；落在标签间隙 / 空白处为 null。 */
  zone: TabDropZone | null;
  /** 指针下的标签元素外框（zone 非 null 时给出）。 */
  rect: DOMRect | null;
}

export const TAB_BAR_ATTR_SELECTOR = "[data-workspace-tab-bar]";
export const TAB_ID_ATTR_SELECTOR = "[data-workspace-tab-id]";
const TAB_SCROLLER_SELECTOR = ".sd-workspaceTabScroller";

/** 按指针在标签内的横向位置分出前 / 合并 / 后三区；ratio<=0 时退化为左右两半。 */
export function resolveTabDropZone(
  x: number,
  rect: { left: number; width: number },
  centerRatio: number,
): TabDropZone {
  const offset = x - rect.left;
  if (centerRatio > 0) {
    const side = (rect.width * (1 - centerRatio)) / 2;
    if (offset >= side && offset <= rect.width - side) return "merge";
  }
  return offset < rect.width / 2 ? "before" : "after";
}

function lineAt(rect: DOMRect, placement: TabReorderPlacement) {
  return {
    x: placement === "before" ? rect.left : rect.right,
    top: rect.top + INSERT_LINE_INSET_PX,
    bottom: rect.bottom - INSERT_LINE_INSET_PX,
  };
}

function targetFor(id: string, barId: string, placement: TabReorderPlacement, rect: DOMRect) {
  return { id, barId, placement, line: lineAt(rect, placement) };
}

/** 指针落在标签条但不在标签上：按间隙 / 首尾 / 空白推算插入位置。 */
function gapTarget(bar: HTMLElement, barId: string, x: number, y: number): TabInsertTarget | null {
  const list = bar.querySelector<HTMLElement>(TAB_SCROLLER_SELECTOR);
  if (!list) return null;
  const listRect = list.getBoundingClientRect();
  if (y < listRect.top || y > listRect.bottom) return null;
  const tabEls = Array.from(list.querySelectorAll<HTMLElement>(TAB_ID_ATTR_SELECTOR));
  const first = tabEls[0];
  const last = tabEls[tabEls.length - 1];
  const firstId = first?.dataset.workspaceTabId;
  const lastId = last?.dataset.workspaceTabId;
  if (first && firstId && x < first.getBoundingClientRect().left) {
    return targetFor(firstId, barId, "before", first.getBoundingClientRect());
  }
  for (let i = 1; i < tabEls.length; i += 1) {
    const current = tabEls[i];
    const currentId = current.dataset.workspaceTabId;
    if (!currentId) continue;
    const currentRect = current.getBoundingClientRect();
    if (x >= tabEls[i - 1].getBoundingClientRect().right && x <= currentRect.left) {
      return targetFor(currentId, barId, "before", currentRect);
    }
  }
  if (last && lastId && x > last.getBoundingClientRect().right) {
    return targetFor(lastId, barId, "after", last.getBoundingClientRect());
  }
  return {
    id: null,
    barId,
    placement: "after",
    line: {
      x: Math.max(
        listRect.left + INSERT_LINE_INSET_PX,
        Math.min(x, listRect.right - INSERT_LINE_INSET_PX),
      ),
      top: listRect.top + INSERT_LINE_INSET_PX,
      bottom: listRect.bottom - INSERT_LINE_INSET_PX,
    },
  };
}

/** 由指针位置命中标签栏；不在任何标签栏上时返回 null。 */
export function hitTestTabBar(x: number, y: number, centerRatio: number): TabHit | null {
  const el = document.elementFromPoint(x, y);
  const bar = el?.closest<HTMLElement>(TAB_BAR_ATTR_SELECTOR);
  const barId = bar?.dataset.workspaceTabBarId;
  if (!bar || !barId) return null;
  const tab = el?.closest<HTMLElement>(TAB_ID_ATTR_SELECTOR);
  const id = tab?.dataset.workspaceTabId;
  if (tab && id) {
    const rect = tab.getBoundingClientRect();
    const zone = resolveTabDropZone(x, rect, centerRatio);
    const placement: TabReorderPlacement =
      zone === "merge" ? (x < rect.left + rect.width / 2 ? "before" : "after") : zone;
    return { target: targetFor(id, barId, placement, rect), zone, rect };
  }
  const target = gapTarget(bar, barId, x, y);
  return target ? { target, zone: null, rect: null } : null;
}
