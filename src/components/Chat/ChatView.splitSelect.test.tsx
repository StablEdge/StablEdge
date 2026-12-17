/**
 * F18 回归：两栏时在左栏点标签，对话就在左栏打开。走真实事件路径：标签的 pointerdown 由
 * useTabPointerDrag 的 handler 处理并 preventDefault（浏览器因此不再派发兼容 mousedown，
 * 这里也不补发），随后 pointerup + click。
 */
import { fireEvent, render } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const EMPTY_MESSAGES_PAGE = {
  segmentsJson: JSON.stringify([]),
  hasMore: false,
  minSeqNo: null,
  maxSeqNo: null,
  totalCount: 0,
  revision: 0,
};
vi.mock("../../platform/invoke", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/invoke")>("../../platform/invoke");
  const reply = (cmd: string) =>
    Promise.resolve(
      cmd === CMD.THREAD_MESSAGES_LOAD_PAGE
        ? EMPTY_MESSAGES_PAGE
        : cmd === CMD.THREAD_LINK_LIST
          ? []
          : undefined,
    );
  return { ...actual, invokeCmd: reply, invokeCommand: reply };
});
vi.mock("../../platform/listen", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/listen")>("../../platform/listen");
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});
vi.mock("@ant-design/x-markdown/es/XMarkdown/index.css", () => ({}));
vi.mock("../../features/chat/ChatThreadView", () => ({
  ChatThreadView: ({ threadId, active }: { threadId: string | null; active: boolean }) => (
    <div data-testid="chat-thread" data-active={active ? "true" : "false"}>
      {threadId ?? "draft"}
    </div>
  ),
}));
vi.mock("../../features/media/viewer/MediaViewer", () => ({ MediaViewer: () => null }));
vi.mock("./ChatResourceContextMenu", () => ({ ChatResourceContextMenu: () => null }));
vi.mock("./ChatSelectionToolbar", () => ({ ChatSelectionToolbar: () => null }));

import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId, chatGroupTabs } from "../../stores/chatActions/chatGroupActions";
import { ChatView } from "./ChatView";

const LEFT = "left";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d"];

function seed(right: { tabIds: string[]; activeId: string }) {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({
      id,
      title: `T-${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    subagentTabs: {},
    openTabIds: ["a", "b"],
    activeThreadId: "a",
    // 焦点在右栏：左栏是快照。
    chatGroups: [
      { id: LEFT, tabIds: ["a", "b"], activeId: "a" },
      { id: RIGHT, ...right },
    ],
    focusedChatGroupId: LEFT,
    streamingByThread: {},
    completedUnreadThreadIds: [],
    pinnedTabIds: [],
    renderPagesByThread: Object.fromEntries(
      IDS.map((id) => [id, { segments: [], hasMoreBefore: false } as never]),
    ),
    messageLoadStatusByThread: Object.fromEntries(IDS.map((id) => [id, "loaded" as const])),
  });
  useChatStore.getState().focusChatGroup(RIGHT);
}

function pane(groupId: string) {
  const s = useChatStore.getState();
  return { tabIds: chatGroupTabs(s, groupId), activeId: chatGroupActiveId(s, groupId) };
}

/** 真实点击：pointerdown（被拖拽 handler preventDefault）→ pointerup → click，不补发 mousedown。 */
function clickTab(container: HTMLElement, groupId: string, threadId: string) {
  const tab = container.querySelector<HTMLElement>(
    `[data-chat-group="${groupId}"] [data-workspace-tab-id="${threadId}"]`,
  );
  if (!tab) throw new Error(`tab ${threadId} not found in ${groupId}`);
  tab.setPointerCapture = vi.fn();
  tab.hasPointerCapture = vi.fn(() => false);
  tab.releasePointerCapture = vi.fn();
  const pointer = { button: 0, clientX: 5, clientY: 5, pointerId: 1 };
  const notPrevented = fireEvent.pointerDown(tab, pointer);
  expect(notPrevented).toBe(false);
  fireEvent.pointerUp(tab, pointer);
  fireEvent.click(tab, pointer);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => seed({ tabIds: ["c", "d"], activeId: "d" }));

describe("分栏点标签（F18）", () => {
  it("焦点在右栏时点左栏标签：左栏激活被点的对话，右栏标签与当前对话不变", () => {
    const { container } = render(<ChatView />);
    clickTab(container, LEFT, "b");
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "b" });
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d"], activeId: "d" });
    const left = container.querySelector(`[data-chat-group="${LEFT}"]`);
    expect(left).toHaveAttribute("data-chat-group-focused", "true");
  });

  it("同一对话开在两栏时点左栏：左栏激活，右栏不变", () => {
    seed({ tabIds: ["b", "d"], activeId: "d" });
    const { container } = render(<ChatView />);
    clickTab(container, LEFT, "b");
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "b" });
    expect(pane(RIGHT)).toEqual({ tabIds: ["b", "d"], activeId: "d" });
  });

  it("只按下不松手（拖拽起手）也把焦点切到按下的那一栏", () => {
    const { container } = render(<ChatView />);
    const tab = container.querySelector<HTMLElement>(
      `[data-chat-group="${LEFT}"] [data-workspace-tab-id="a"]`,
    )!;
    tab.setPointerCapture = vi.fn();
    fireEvent.pointerDown(tab, { button: 0, clientX: 5, clientY: 5, pointerId: 1 });
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
  });
});
