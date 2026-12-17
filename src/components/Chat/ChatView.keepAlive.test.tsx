// @vitest-environment jsdom
/**
 * 阶段 5：每栏只保留最近激活的若干个后台标签（长对话内存优化后为 2 个），
 * 流式中 / 有排队消息 / 输入框有未落定附件的不卸载。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_KEEP_ALIVE_MAX, markThreadComposerPending } from "../../features/chat/keep-alive";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";

const TABS = ["t1", "t2", "t3", "t4", "t5", "t6"];

const chatState = {
  activeThreadId: "t1",
  openTabIds: TABS,
  chatGroups: [{ id: "g0", tabIds: [] as string[], activeId: null as string | null }],
  focusedChatGroupId: "g0",
  focusChatGroup: vi.fn(),
  streamingByThread: {} as Record<string, unknown>,
};

vi.mock("@ant-design/x-markdown/es/XMarkdown/index.css", () => ({}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(chatState),
    { getState: () => chatState },
  ),
}));
vi.mock("./ConversationTabs", () => ({ ConversationTabs: () => null }));
vi.mock("../../features/conversation-find", () => ({
  ConversationFindTabLayer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../../features/media/viewer/MediaViewer", () => ({ MediaViewer: () => null }));
vi.mock("./ChatResourceContextMenu", () => ({ ChatResourceContextMenu: () => null }));
vi.mock("./ChatSelectionToolbar", () => ({ ChatSelectionToolbar: () => null }));
vi.mock("../../features/chat/ChatThreadView", () => ({
  ChatThreadView: ({ threadId, active }: { threadId: string | null; active: boolean }) => (
    <div data-testid="chat-thread" data-active={active ? "true" : "false"}>
      {threadId ?? "draft"}
    </div>
  ),
}));

import { ChatView } from "./ChatView";

function mountedIds() {
  return screen.getAllByTestId("chat-thread").map((element) => element.textContent);
}

/** 依次激活这些标签，返回最后一次渲染。 */
function visit(ids: string[]) {
  chatState.activeThreadId = ids[0];
  const view = render(<ChatView />);
  for (const id of ids.slice(1)) {
    chatState.activeThreadId = id;
    view.rerender(<ChatView />);
  }
  return view;
}

beforeEach(() => {
  chatState.streamingByThread = {};
  useQueuedMessageStore.setState({ queueByThread: {}, pausedByThread: {} });
  for (const id of TABS) markThreadComposerPending(id, false);
});

describe("ChatView keep-alive limit", () => {
  it("启动时只挂载活动标签", () => {
    visit(["t3"]);
    expect(mountedIds()).toEqual(["t3"]);
  });

  it("后台标签超过上限时卸载最久未激活的", () => {
    visit(TABS);
    expect(CHAT_KEEP_ALIVE_MAX).toBe(2);
    expect(mountedIds()).toEqual(["t4", "t5", "t6"]);
    expect(screen.getByText("t6")).toHaveAttribute("data-active", "true");
  });

  it("切回已卸载的标签时重新挂载，并按最近激活顺序淘汰", () => {
    const view = visit(TABS);
    chatState.activeThreadId = "t1";
    view.rerender(<ChatView />);
    expect(mountedIds()).toEqual(["t1", "t5", "t6"]);
  });

  it("正在流式输出的标签不卸载", () => {
    chatState.streamingByThread = { t1: { turnId: "x" } };
    visit(TABS);
    expect(mountedIds()).toEqual(["t1", "t4", "t5", "t6"]);
  });

  it("有排队消息的标签不卸载", () => {
    useQueuedMessageStore.getState().enqueue("t2", { threadId: "t2", content: "later" });
    visit(TABS);
    expect(mountedIds()).toEqual(["t2", "t4", "t5", "t6"]);
  });

  it("输入框有未落定附件的标签不卸载", () => {
    markThreadComposerPending("t1", true);
    visit(TABS);
    expect(mountedIds()).toEqual(["t1", "t4", "t5", "t6"]);
  });
});
