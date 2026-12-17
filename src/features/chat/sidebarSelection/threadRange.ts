/**
 * Shift+点击区间多选（0086）。
 *
 * - 锚点：最后一次普通单击或 Ctrl / ⌘ 点击的对话，按选区范围记；Shift+点击不移动锚点，
 *   连续 Shift+点击都从同一个锚点重新圈。
 * - 区间按当前可见顺序算：取本行所在抽屉里渲染出来的对话行，跳过收起的分组 / fork 组
 *   （`Collapse` 收起时内容带 `inert` / `aria-hidden`）和嵌套子抽屉里的行。
 * - 锚点不在同一范围、或已不可见（被删、收起、翻页翻走）时拿不到区间，调用方按 Ctrl 点击处理。
 */
import { SIDEBAR_SELECTION_SCOPE_SELECTOR, SIDEBAR_THREAD_ROW_SELECTOR } from "./constants";

interface SelectionAnchor {
  scope: string;
  id: string;
}

let anchor: SelectionAnchor | null = null;

export function setSelectionAnchor(scope: string, id: string): void {
  anchor = { scope, id };
}

/** 测试与卸载用：清掉锚点。 */
export function resetSelectionAnchor(): void {
  anchor = null;
}

/** 从 `row` 往上到 `container`（不含）之间有收起的祖先：这行现在看不见。 */
function hiddenWithin(row: Element, container: Element): boolean {
  for (let el: Element | null = row; el && el !== container; el = el.parentElement) {
    if (el.hasAttribute("inert") || el.getAttribute("aria-hidden") === "true") return true;
  }
  return false;
}

/** `row` 所在抽屉里当前可见的对话 id，按 DOM（即显示）顺序去重。 */
export function visibleThreadIdsAround(row: Element): string[] {
  const container = row.closest(SIDEBAR_SELECTION_SCOPE_SELECTOR);
  if (!container) return [];
  const ids: string[] = [];
  for (const item of container.querySelectorAll(SIDEBAR_THREAD_ROW_SELECTOR)) {
    if (item.closest(SIDEBAR_SELECTION_SCOPE_SELECTOR) !== container) continue;
    if (hiddenWithin(item, container)) continue;
    const id = item.getAttribute("data-thread-id");
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * 锚点到 `threadId` 的可见区间（含两端，按显示顺序）；拿不到区间时返回 `null`。
 * `row` 是被点的那一行（或行里的任意元素）。
 */
export function rangeFromAnchor(scope: string, threadId: string, row: Element): string[] | null {
  if (!anchor || anchor.scope !== scope) return null;
  const ids = visibleThreadIdsAround(row);
  const from = ids.indexOf(anchor.id);
  const to = ids.indexOf(threadId);
  if (from < 0 || to < 0) return null;
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}
