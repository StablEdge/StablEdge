/**
 * 标签组 / 下拉测试共用的数据与 jsdom 布局模拟（组件夹具见 slaveMenuTestHarness.tsx）。
 */
import { vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { onConversationTabDrop } from "../tab-drag/conversationTabChatDrop";
import type { ThreadLinkGroup } from "./threadLinkApi";

export const TAB_WIDTH = 100;
export const TAB_HEIGHT = 32;
/** 输入框所在的纵向区间，以及其下方对话区的纵坐标。 */
export const COMPOSER_TOP = 200;
export const COMPOSER_BOTTOM = 300;
export const PANE_Y = 400;

export function linkGroup(states: Partial<Record<string, "error">> = {}): ThreadLinkGroup {
  return {
    master_thread_id: "m",
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: ["s1", "s2"].map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: states[id] ?? null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

/** 标签栏外松手的处理函数：标签与下拉行都应调到它（与 ConversationTabs 同一份）。 */
export const externalDrop = vi.fn((id: string, x: number, y: number) =>
  onConversationTabDrop(
    id,
    resolveThreadDisplayTitle(
      useChatStore.getState().threads.find((thread) => thread.id === id)?.title ?? "",
    ),
    x,
    y,
  ),
);

function stubTab(el: HTMLElement, index: number) {
  el.getBoundingClientRect = () => new DOMRect(index * TAB_WIDTH, 0, TAB_WIDTH, TAB_HEIGHT);
  el.setPointerCapture = vi.fn();
  el.hasPointerCapture = vi.fn(() => false);
  el.releasePointerCapture = vi.fn();
}

/**
 * jsdom 没有布局：标签按当前 DOM 顺序每个 100px 宽排在 y∈[0,32)；输入框在 [200,300)，
 * 其余纵坐标落在对话区。命中标签栏时按最新 DOM 重新布局。
 */
export function layoutTabs(container: HTMLElement) {
  const tabs = () => Array.from(container.querySelectorAll<HTMLElement>("[data-workspace-tab-id]"));
  const relayout = () => tabs().forEach(stubTab);
  relayout();
  document.elementFromPoint = (x: number, y: number) => {
    if (y < TAB_HEIGHT) {
      relayout();
      return tabs()[Math.floor(x / TAB_WIDTH)] ?? null;
    }
    if (y >= COMPOSER_TOP && y < COMPOSER_BOTTOM) {
      return container.querySelector('[data-testid="composer"]');
    }
    return container.querySelector('[data-testid="pane-body"]');
  };
  const byId = (id: string) => tabs().find((el) => el.dataset.workspaceTabId === id)!;
  const order = () => tabs().map((el) => el.dataset.workspaceTabId);
  return { byId, order, relayout };
}

/** 窗口级指针序列：下拉行没有指针捕获，拖拽会话在 window 上跟踪移动和松手。 */
export function pointerTo(x: number, y: number, kind: "pointerMove" | "pointerUp") {
  const Ctor = window.PointerEvent ?? window.MouseEvent;
  const type = kind === "pointerMove" ? "pointermove" : "pointerup";
  window.dispatchEvent(new Ctor(type, { clientX: x, clientY: y, bubbles: true, button: 0 }));
}
