import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { useChatStore } from "../../stores/chatStore";
import { SIDEBAR_MENU_SELECT_HOLD_MS } from "./workspaceSidebar/constants";
import { SidebarThreadItem } from "./SidebarThreadItem";

const referenceThreadInNewChat = vi.hoisted(() => vi.fn());
vi.mock("../../features/chat/threadReference", () => ({ referenceThreadInNewChat }));

const startContextReferenceDrag = vi.hoisted(() => vi.fn());
vi.mock("../../platform/contextReferenceDrag", () => ({ startContextReferenceDrag }));

const exportThreadMarkdown = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../features/chat/markdown-export/exportThreadMarkdown", () => ({
  exportThreadMarkdown,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const THREAD: Thread = { id: "thread-1", title: "排查登录", createdAt: 1, updatedAt: 1 };

function renderItem(thread: Thread = THREAD) {
  const handlers = {
    onSwitch: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  };
  render(<SidebarThreadItem thread={thread} isActive={false} {...handlers} />);
  return handlers;
}

const SUBAGENT_THREAD: Thread = {
  ...THREAD,
  forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 1, subagentThreadId: "sub" },
};

/**
 * 占不占图标格只看静态类型（用户 11-08 16:09）：无图标的对话不渲染图标格，文字落在图标格起点；
 * 置顶是状态，图钉跟在标题后，置顶 / 取消置顶不让文字左右跳。
 */
describe("SidebarThreadItem 图标列对齐", () => {
  it("无图标的对话不渲染图标格，标题是行内第一个元素", () => {
    renderItem();
    expect(screen.queryByTestId("sidebar-thread-icon-slot")).toBeNull();
    const title = screen.getByText("排查登录");
    expect(title.closest("button")?.firstElementChild?.firstElementChild).toContainElement(title);
  });

  it("有图标的对话照常渲染 18 宽图标格，标题紧跟图标格", () => {
    renderItem(SUBAGENT_THREAD);
    const slot = screen.getByTestId("sidebar-thread-icon-slot");
    expect(slot).toHaveClass("w-sidebar-icon-cell", "shrink-0");
    expect(slot).toContainElement(screen.getByTestId("sidebar-thread-lead-bot"));
    expect(slot.nextElementSibling).toContainElement(screen.getByText("排查登录"));
  });

  it("置顶的普通对话不占图标格，图钉在标题后（11 号实心，与项目抽屉头同一常量），标题截断时不挤掉", () => {
    renderItem({ ...THREAD, isPinned: true });
    expect(screen.queryByTestId("sidebar-thread-icon-slot")).toBeNull();
    const title = screen.getByText("排查登录");
    const pin = screen.getByTestId("sidebar-thread-pin");
    expect(title).toHaveClass("truncate");
    expect(title.nextElementSibling).toBe(pin);
    expect(pin).toHaveAttribute("width", "11");
    expect(pin).toHaveClass("shrink-0", "fill-current", "opacity-70");
    expect(screen.queryByTestId("sidebar-thread-lead-pin")).toBeNull();
  });

  it("置顶的子任务对话照样占格显示机器人图标，图钉在标题后", () => {
    renderItem({ ...SUBAGENT_THREAD, isPinned: true });
    const slot = screen.getByTestId("sidebar-thread-icon-slot");
    expect(slot).toContainElement(screen.getByTestId("sidebar-thread-lead-bot"));
    expect(slot).not.toContainElement(screen.getByTestId("sidebar-thread-pin"));
    expect(screen.getByText("排查登录").nextElementSibling).toBe(
      screen.getByTestId("sidebar-thread-pin"),
    );
  });

  it("显式传 iconSlot（含 null，主对话的网络钮叠在格上）时照常占格", () => {
    const handlers = {
      onSwitch: vi.fn(),
      onDelete: vi.fn(),
      onRename: vi.fn(),
      onTogglePin: vi.fn(),
    };
    render(<SidebarThreadItem thread={THREAD} isActive={false} iconSlot={null} {...handlers} />);
    expect(screen.getByTestId("sidebar-thread-icon-slot").childElementCount).toBe(0);
  });
});

describe("SidebarThreadItem 右键菜单", () => {
  it("行内不渲染悬停按钮，右键弹出置顶 / 重命名 / 引用到新对话 / 新窗口打开 / 导出 / 归档 / 删除", async () => {
    const handlers = renderItem();
    expect(screen.queryByTitle("thread.delete")).toBeNull();

    fireEvent.contextMenu(screen.getByTestId("sidebar-thread-item"), { clientX: 10, clientY: 20 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "thread.pin",
      "thread.rename",
      "thread.referenceInNewChat",
      "thread.openInNewWindow",
      "thread.exportMarkdown",
      "thread.archive",
      "thread.delete",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "thread.pin" }));
    await waitFor(() => expect(handlers.onTogglePin).toHaveBeenCalledWith("thread-1", true));
    expect(handlers.onSwitch).not.toHaveBeenCalled();
  });

  it("引用到新对话带上当前标题与所属项目", async () => {
    renderItem({ ...THREAD, workspaceUuid: "ws-1" });
    fireEvent.contextMenu(screen.getByTestId("sidebar-thread-item"), { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.referenceInNewChat" }));
    await waitFor(() =>
      expect(referenceThreadInNewChat).toHaveBeenCalledWith({
        id: "thread-1",
        title: "排查登录",
        workspaceUuid: "ws-1",
      }),
    );
  });

  it("没有可分叉的回答时仍能导出为 Markdown，导出整条对话", async () => {
    renderItem();
    fireEvent.contextMenu(screen.getByTestId("sidebar-thread-item"), { clientX: 10, clientY: 20 });
    expect(screen.queryByRole("menuitem", { name: "tabMenu.forkThread" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.exportMarkdown" }));
    await waitFor(() => expect(exportThreadMarkdown).toHaveBeenCalledWith(THREAD));
  });

  it("菜单里的重命名进入行内编辑，删除交给上层", async () => {
    const handlers = renderItem();
    const row = screen.getByTestId("sidebar-thread-item");

    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.rename" }));
    expect(await screen.findByDisplayValue("排查登录")).toBeTruthy();
    fireEvent.keyDown(screen.getByDisplayValue("排查登录"), { key: "Escape" });

    fireEvent.contextMenu(row, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.delete" }));
    await waitFor(() => expect(handlers.onDelete).toHaveBeenCalledWith("thread-1"));
  });
});

describe("SidebarThreadItem 侧栏拖拽落点", () => {
  const handlers = () => ({
    onSwitch: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  });

  it("拖拽时把本行 id 和光标位置交给落点解析", () => {
    const candidate = { element: document.createElement("div"), drop: vi.fn() };
    const resolveDropTarget = vi.fn(() => candidate);
    render(
      <SidebarThreadItem
        thread={THREAD}
        isActive={false}
        {...handlers()}
        resolveDropTarget={resolveDropTarget}
      />,
    );

    const titleButton = screen.getByText("排查登录").closest("button");
    fireEvent.pointerDown(titleButton!, { button: 0, clientX: 5, clientY: 5 });
    const options = startContextReferenceDrag.mock.calls.at(-1)?.[3];
    expect(options.resolveDropTarget(30, 40)).toBe(candidate);
    expect(resolveDropTarget).toHaveBeenCalledWith("thread-1", 30, 40);
  });

  it("不在项目抽屉里时只保留拖进输入框", () => {
    render(<SidebarThreadItem thread={THREAD} isActive={false} {...handlers()} />);
    const titleButton = screen.getByText("排查登录").closest("button");
    fireEvent.pointerDown(titleButton!, { button: 0, clientX: 5, clientY: 5 });
    expect(startContextReferenceDrag.mock.calls.at(-1)?.[3].resolveDropTarget).toBeUndefined();
  });
});

describe("SidebarThreadItem 行尾状态位", () => {
  const pendingQuestion = {
    id: "seg-q",
    threadId: "thread-1",
    turnId: "turn-1",
    seqNo: 1,
    role: "assistant",
    segType: "ask_question",
    content: "",
    metadata: { questions: [] },
  } as unknown as import("../../entities/chat/types").ChatSegment;

  function setChat(patch: Partial<import("../../stores/chatState").ChatState>) {
    useChatStore.setState({
      streamingByThread: {},
      completedUnreadThreadIds: [],
      interruptedThreadIds: [],
      segmentsByThread: {},
      ...patch,
    });
  }

  it("有待处理卡片：红色转圈盖过运行中，文案复用 chat:tabs.intervention.*", () => {
    setChat({
      streamingByThread: { "thread-1": { streamId: "s", turnId: "turn-1" } },
      segmentsByThread: { "thread-1": [pendingQuestion] },
    });
    renderItem();
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-state", "attention");
    expect(box).toHaveAttribute("title", "tabs.intervention.question");
    expect(screen.getByRole("img", { name: "tabs.intervention.question" })).toHaveClass(
      "text-danger",
    );
  });

  it("意外中断：红点盖过未读，文案复用 chat:tabs.interrupted", () => {
    setChat({ interruptedThreadIds: ["thread-1"], completedUnreadThreadIds: ["thread-1"] });
    renderItem();
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveAttribute("data-state", "interrupted");
    expect(box).toHaveAttribute("title", "tabs.interrupted");
    expect(box.querySelector(".bg-danger")).not.toBeNull();
    expect(box.querySelector(".bg-brand-500")).toBeNull();
  });

  it("中断只标自己这一行", () => {
    setChat({ interruptedThreadIds: ["thread-2"] });
    renderItem();
    expect(screen.queryByTestId("activity-indicator")).not.toBeInTheDocument();
  });
});

/** 悬浮抽屉只靠 hover 撑着：重命名期间鼠标移出抽屉，整个列表被卸掉，输入框随之消失。 */
describe("SidebarThreadItem 悬浮抽屉里重命名", () => {
  it("菜单打开、选中到进入编辑、编辑中都撑住抽屉，结束后释放", () => {
    vi.useFakeTimers();
    try {
      useSidebarFloatingStore.setState({ holds: 0 });
      const holds = () => useSidebarFloatingStore.getState().holds;
      renderItem();

      fireEvent.contextMenu(screen.getByTestId("sidebar-thread-item"), {
        clientX: 10,
        clientY: 20,
      });
      expect(holds()).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole("menuitem", { name: "thread.rename" }));
      // 菜单已卸载、编辑态还没进来的空档里也不能掉到 0
      expect(holds()).toBeGreaterThan(0);
      act(() => vi.advanceTimersByTime(0));
      act(() => vi.advanceTimersByTime(SIDEBAR_MENU_SELECT_HOLD_MS));
      const input = screen.getByDisplayValue("排查登录");
      expect(holds()).toBe(1);

      fireEvent.keyDown(input, { key: "Escape" });
      expect(holds()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
