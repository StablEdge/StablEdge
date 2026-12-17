/**
 * 分栏对话区拖动测试共用的 jsdom 布局：各栏按 DOM 顺序横排，每栏 `PANE_WIDTH` 宽、
 * `PANE_HEIGHT` 高；标签栏在 y∈[0,TAB_HEIGHT)，栏内每个标签 `TAB_WIDTH` 宽；其余纵坐标落在
 * 该栏的对话区。每次命中都按最新 DOM 重新布局（拖动后标签会换栏）。
 */
import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";

export const PANE_WIDTH = 1000;
export const PANE_HEIGHT = 800;
export const TAB_WIDTH = 100;
export const TAB_HEIGHT = 32;
/** 对话区中部（不靠任何一条边）的纵坐标。 */
export const BODY_Y = PANE_HEIGHT / 2;
/** 落点在标签内的横向位置：左侧 / 中区 / 右侧。 */
export const TAB_PART = { BEFORE: 0.1, MERGE: 0.5, AFTER: 0.9 } as const;

const PANE_SELECTOR = "[data-chat-group]";
const TAB_SELECTOR = "[data-workspace-tab-id]";
const SCROLLER_SELECTOR = ".sd-workspaceTabScroller";

function stubRect(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

export function layoutPanes(container: HTMLElement) {
  const panes = () => Array.from(container.querySelectorAll<HTMLElement>(PANE_SELECTOR));
  const tabsOf = (pane: HTMLElement) =>
    Array.from(pane.querySelectorAll<HTMLElement>(TAB_SELECTOR));
  const relayout = () =>
    panes().forEach((pane, p) => {
      const left = p * PANE_WIDTH;
      stubRect(pane, left, 0, PANE_WIDTH, PANE_HEIGHT);
      const scroller = pane.querySelector<HTMLElement>(SCROLLER_SELECTOR);
      if (scroller) stubRect(scroller, left, 0, PANE_WIDTH, TAB_HEIGHT);
      tabsOf(pane).forEach((tab, i) => {
        stubRect(tab, left + i * TAB_WIDTH, 0, TAB_WIDTH, TAB_HEIGHT);
        tab.setPointerCapture = vi.fn();
        tab.hasPointerCapture = vi.fn(() => false);
        tab.releasePointerCapture = vi.fn();
      });
    });
  relayout();
  document.elementFromPoint = (x: number, y: number) => {
    relayout();
    const index = Math.floor(x / PANE_WIDTH);
    const pane = panes()[index];
    if (!pane || y < 0 || y >= PANE_HEIGHT) return null;
    if (y < TAB_HEIGHT) {
      const local = x - index * PANE_WIDTH;
      return tabsOf(pane)[Math.floor(local / TAB_WIDTH)] ?? pane.querySelector(SCROLLER_SELECTOR);
    }
    return pane.querySelector<HTMLElement>('[data-testid="chat-thread"]') ?? pane;
  };
  const paneOf = (groupId: string) =>
    container.querySelector<HTMLElement>(`[data-chat-group="${groupId}"]`);
  const order = (groupId: string) => {
    const pane = paneOf(groupId);
    return pane ? tabsOf(pane).map((tab) => tab.dataset.workspaceTabId) : [];
  };
  const tab = (groupId: string, id: string) => {
    // 拖动后可能换栏 / 新开栏，取标签前先按最新 DOM 布局，新渲染的标签也带上桩。
    relayout();
    const found = paneOf(groupId)?.querySelector<HTMLElement>(`[data-workspace-tab-id="${id}"]`);
    if (!found) throw new Error(`tab ${id} not found in ${groupId}`);
    return found;
  };
  return { panes, order, tab, relayout };
}

/** 第 `paneIndex` 栏第 `tabIndex` 个标签上某个位置的横坐标。 */
export function tabX(paneIndex: number, tabIndex: number, part: number): number {
  return paneIndex * PANE_WIDTH + (tabIndex + part) * TAB_WIDTH;
}

/** 在标签上按下、越过拖拽阈值移到落点（不松手）。 */
export function startTabDrag(tab: HTMLElement, x: number, y: number) {
  const rect = tab.getBoundingClientRect();
  const from = { clientX: rect.left + rect.width / 2, clientY: TAB_HEIGHT / 2, pointerId: 1 };
  fireEvent.pointerDown(tab, { ...from, button: 0 });
  fireEvent.pointerMove(tab, { clientX: x, clientY: y, pointerId: 1 });
}

export function endTabDrag(tab: HTMLElement, x: number, y: number) {
  fireEvent.pointerUp(tab, { clientX: x, clientY: y, pointerId: 1 });
}

/** 按下 → 移到落点 → 松手。 */
export function dragTabTo(tab: HTMLElement, x: number, y: number) {
  startTabDrag(tab, x, y);
  endTabDrag(tab, x, y);
}
