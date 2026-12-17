import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const chatState = {
  modeByThread: {},
  activeThreadId: "thread-1",
  openTabIds: ["thread-1"],
  chatGroups: [{ id: "g0", tabIds: [] as string[], activeId: null as string | null }],
  focusedChatGroupId: "g0",
  focusChatGroup: vi.fn(),
  segmentsByThread: {},
  fileOutputsByThread: {},
  streamingByThread: {},
  isStreaming: false,
  currentStreamingTurnId: null,
  sendMessage: vi.fn(),
  executePlan: vi.fn(),
  stopStreaming: vi.fn(),
  setThreadMode: vi.fn(),
};
const resourceFromContextMenuMock = vi.hoisted(() => vi.fn());
const selectionFromContextMenuMock = vi.hoisted(() =>
  vi.fn((): { text: string; threadId: string | null } | null => null),
);
const insertIntoComposerMock = vi.hoisted(() => vi.fn());

vi.mock("@ant-design/x-markdown/es/XMarkdown/index.css", () => ({}));

vi.mock("../../stores/chatStore", () => ({
  buildRenderTurns: () => [],
  useChatStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(chatState),
    { getState: () => chatState },
  ),
}));

vi.mock("../../stores/modelStore", () => ({
  useModelStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedModelKey: "",
      effortByModel: {},
      enableThinking: true,
      setEnableThinking: vi.fn(),
    }),
}));
vi.mock("./chatResourceTarget", () => ({
  resourceFromContextMenu: resourceFromContextMenuMock,
  selectionFromContextMenu: selectionFromContextMenuMock,
}));
vi.mock("../../features/chat/composerInsert", () => ({
  insertIntoComposer: insertIntoComposerMock,
  useComposerInsertRegistry: (selector: (state: { ids: Record<string, true> }) => unknown) =>
    selector({ ids: { "thread-1": true } }),
}));

vi.mock("./ChatMessageList", () => ({
  ChatMessageList: () => <div data-testid="chat-list">chat-list</div>,
}));
vi.mock("./ChatComposer", () => ({
  ChatComposer: () => <div>composer</div>,
}));
vi.mock("./ConversationTabs", () => ({
  ConversationTabs: () => <div>tabs</div>,
}));
vi.mock("../../features/chat/ChatThreadView", () => ({
  ChatThreadView: ({
    threadId,
    active,
    focused,
  }: {
    threadId: string | null;
    active: boolean;
    focused?: boolean;
  }) => (
    <div
      data-active={active ? "true" : "false"}
      data-focused={focused ? "true" : "false"}
      data-testid="chat-thread"
    >
      {threadId ?? "draft"}
    </div>
  ),
}));
vi.mock("./useChatScroll", () => ({
  useChatScroll: () => ({
    scrollContainerRef: { current: null },
    contentWrapRef: { current: null },
    messagesEndRef: { current: null },
    showScrollBtn: false,
    resumeAutoScroll: vi.fn(),
  }),
}));
vi.mock("./useChatAutocomplete", () => ({
  useChatAutocomplete: () => ({}),
}));
vi.mock("./useChatAttachments", () => ({
  useChatAttachments: () => ({
    attachedFiles: [],
    setAttachedFiles: vi.fn(),
    isCopyingFiles: false,
    setIsCopyingFiles: vi.fn(),
    isDragOver: false,
    handleFilePick: vi.fn(),
    handleFolderPick: vi.fn(),
    handlePaste: vi.fn(),
    handleDragOver: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));
vi.mock("./useComposerHandlers", () => ({
  useComposerHandlers: () => ({
    handleSend: vi.fn(),
    handleInput: vi.fn(),
    handleKeyDown: vi.fn(),
  }),
}));

import { ChatView } from "./ChatView";

describe("ChatView", () => {
  it("隐藏对话区默认右键菜单", () => {
    resourceFromContextMenuMock.mockReturnValue(null);
    render(<ChatView />);
    const chatRoot = screen.getByTestId("chat-thread").parentElement;
    expect(chatRoot).not.toBeNull();
    const prevented = !fireEvent.contextMenu(chatRoot as HTMLElement, { cancelable: true });
    expect(prevented).toBe(true);
  });

  it("识别到文件地址时显示受控右键菜单", () => {
    resourceFromContextMenuMock.mockReturnValue({
      kind: "path",
      value: "C:\\Users\\alice\\Desktop\\still-title.png",
    });
    render(<ChatView />);
    const chatRoot = screen.getByTestId("chat-thread").parentElement;
    fireEvent.contextMenu(chatRoot as HTMLElement, { clientX: 40, clientY: 50 });

    expect(screen.getByRole("menu")).toBeInTheDocument();
    // 与文件 ↗ 菜单同一份打开方式：内置编辑器、默认程序、所在文件夹、复制路径（外部编辑器异步探测）。
    expect(
      screen.getAllByRole("menuitem").map((item) => item.getAttribute("data-menu-item")),
    ).toEqual(["builtin", "default", "reveal", "copyPath"]);
  });

  it("识别到网址时提供内置浏览器与系统浏览器", () => {
    resourceFromContextMenuMock.mockReturnValue({ kind: "url", value: "https://react.dev/" });
    render(<ChatView />);
    const chatRoot = screen.getByTestId("chat-thread").parentElement;
    fireEvent.contextMenu(chatRoot as HTMLElement, { clientX: 40, clientY: 50 });

    expect(
      screen.getAllByRole("menuitem").map((item) => item.getAttribute("data-menu-item")),
    ).toEqual(["builtinBrowser", "systemBrowser", "copyLink"]);
  });

  it("选中文字时提供复制与复制到对话框", () => {
    resourceFromContextMenuMock.mockReturnValue(null);
    selectionFromContextMenuMock.mockReturnValueOnce({ text: "选中的内容", threadId: "thread-1" });
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    render(<ChatView />);
    const chatRoot = screen.getByTestId("chat-thread").parentElement as HTMLElement;

    fireEvent.contextMenu(chatRoot, { clientX: 10, clientY: 10 });
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    fireEvent.click(items[1]);
    expect(insertIntoComposerMock).toHaveBeenCalledWith("thread-1", "选中的内容");

    selectionFromContextMenuMock.mockReturnValueOnce({ text: "再复制", threadId: null });
    fireEvent.contextMenu(chatRoot, { clientX: 10, clientY: 10 });
    const copyOnly = screen.getAllByRole("menuitem");
    expect(copyOnly).toHaveLength(1);
    fireEvent.click(copyOnly[0]);
    expect(writeText).toHaveBeenCalledWith("再复制");
  });

  it("激活过的对话标签切走后保持挂载", () => {
    chatState.activeThreadId = "thread-1";
    chatState.openTabIds = ["thread-1", "thread-2"];

    const { rerender } = render(<ChatView />);
    chatState.activeThreadId = "thread-2";
    rerender(<ChatView />);

    const views = screen.getAllByTestId("chat-thread");
    expect(views).toHaveLength(2);
    expect(views[0]).toHaveTextContent("thread-1");
    expect(views[0]).toHaveAttribute("data-active", "false");
    expect(views[1]).toHaveTextContent("thread-2");
    expect(views[1]).toHaveAttribute("data-active", "true");
  });

  it("分栏时每栏按自己的标签渲染，聚焦栏读实时状态、其余栏读快照", () => {
    chatState.activeThreadId = "thread-1";
    chatState.openTabIds = ["thread-1"];
    chatState.chatGroups = [
      { id: "g0", tabIds: [], activeId: null },
      { id: "g1", tabIds: ["thread-3"], activeId: "thread-3" },
    ];
    chatState.focusedChatGroupId = "g0";

    const { container } = render(<ChatView />);

    const panes = container.querySelectorAll("[data-chat-group]");
    expect(panes).toHaveLength(2);
    expect(panes[0]).toHaveTextContent("thread-1");
    expect(panes[0].querySelector("[data-testid=chat-thread]")).toHaveAttribute(
      "data-focused",
      "true",
    );
    expect(panes[1]).toHaveTextContent("thread-3");
    const other = panes[1].querySelector("[data-testid=chat-thread]");
    expect(other).toHaveAttribute("data-active", "true");
    expect(other).toHaveAttribute("data-focused", "false");

    fireEvent.mouseDown(panes[1]);
    expect(chatState.focusChatGroup).toHaveBeenCalledWith(
      "g1",
      "group-mousedown",
      expect.objectContaining({ targetInGroup: true }),
    );
  });
});
