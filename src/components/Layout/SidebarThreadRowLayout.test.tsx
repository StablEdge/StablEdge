import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import {
  SIDEBAR_THREAD_ROW_ACTIVE_CLASS,
  SIDEBAR_THREAD_ROW_IDLE_CLASS,
} from "./workspaceSidebar/constants";
import { SidebarThreadItem } from "./SidebarThreadItem";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const THREAD: Thread = { id: "thread-1", title: "排查登录", createdAt: 1, updatedAt: 1 };

function renderRow(props: Partial<Parameters<typeof SidebarThreadItem>[0]> = {}) {
  const handlers = {
    onSwitch: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  };
  render(<SidebarThreadItem thread={THREAD} isActive={false} {...handlers} {...props} />);
  return handlers;
}

beforeEach(() => {
  useChatStore.setState({
    streamingByThread: {},
    completedUnreadThreadIds: [],
    interruptedThreadIds: [],
    segmentsByThread: {},
  });
});

describe("对话行字号、颜色与对齐（设计稿 C）", () => {
  it("未选中用淡色、选中换 text-sidebar；标题 text-body-lg，默认低抽屉头一级 + 图标格 + gap-3", () => {
    renderRow();
    const row = screen.getByTestId("sidebar-thread-item");
    for (const cls of SIDEBAR_THREAD_ROW_IDLE_CLASS.split(" ")) expect(row).toHaveClass(cls);
    const titleButton = screen.getByText("排查登录").closest("button");
    expect(titleButton).toHaveClass("pl-sidebar-indent-1");
    expect(titleButton?.firstElementChild).toHaveClass("gap-3", "text-body-lg");
    // 无图标的普通对话不占图标格；有图标（fork 子行）时图标格仍是 18 宽。
    expect(screen.queryByTestId("sidebar-thread-icon-slot")).toBeNull();
  });

  it("有图标的行图标格为 w-sidebar-icon-cell，与无图标行用同一左内边距", () => {
    renderRow({
      thread: {
        ...THREAD,
        forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 1, subagentThreadId: "sub" },
      },
    });
    expect(screen.getByTestId("sidebar-thread-icon-slot")).toHaveClass("w-sidebar-icon-cell");
    expect(screen.getByText("排查登录").closest("button")).toHaveClass("pl-sidebar-indent-1");
  });

  it("选中行用激活底色与 text-sidebar", () => {
    render(
      <SidebarThreadItem
        thread={THREAD}
        isActive
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
      />,
    );
    const row = screen.getByTestId("sidebar-thread-item");
    for (const cls of SIDEBAR_THREAD_ROW_ACTIVE_CLASS.split(" ")) expect(row).toHaveClass(cls);
  });

  it("子行缩进一级：pl-sidebar-fork-kid，fork 子行画分叉图标并标 data-fork-kid", () => {
    renderRow({ nested: true, forkKid: true });
    expect(screen.getByText("排查登录").closest("button")).toHaveClass("pl-sidebar-fork-kid");
    expect(screen.getByTestId("sidebar-thread-item")).toHaveAttribute("data-fork-kid", "true");
    expect(screen.getByTestId("sidebar-thread-icon-slot")).toContainElement(
      screen.getByTestId("sidebar-thread-lead-fork"),
    );
  });

  it("子任务转成的对话在图标格里画机器人图标", () => {
    renderRow({
      thread: {
        ...THREAD,
        forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 1, subagentThreadId: "sub" },
      },
    });
    expect(screen.getByTestId("sidebar-thread-icon-slot")).toContainElement(
      screen.getByTestId("sidebar-thread-lead-bot"),
    );
  });

  it("普通对话不渲染图标格，不画分叉 / 机器人", () => {
    renderRow();
    expect(screen.queryByTestId("sidebar-thread-icon-slot")).toBeNull();
    expect(screen.queryByTestId("sidebar-thread-lead-fork")).toBeNull();
    expect(screen.queryByTestId("sidebar-thread-lead-bot")).toBeNull();
  });
});

describe("对话行行尾顺序：标题 → ⋯ → 状态位 → 展开箭头", () => {
  it("行尾在标题按钮之外，按 ⋯、状态位、展开钮排列", () => {
    useChatStore.setState({ completedUnreadThreadIds: ["thread-1"] });
    renderRow({ expandSlot: <button data-testid="expand">v</button> });
    const tail = screen.getByTestId("sidebar-thread-tail");
    expect(screen.getByText("排查登录").closest("button")?.nextElementSibling).toBe(tail);
    const more = screen.getByTestId("sidebar-thread-more");
    const indicator = screen.getByTestId("activity-indicator");
    const expand = screen.getByTestId("expand");
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(more, indicator)).toBe(true);
    expect(follows(indicator, expand)).toBe(true);
    expect(tail.contains(more) && tail.contains(indicator) && tail.contains(expand)).toBe(true);
  });

  it("⋯ 平时隐藏、悬停显示，点击打开与右键相同的菜单且不切换对话", () => {
    const handlers = renderRow();
    const more = screen.getByTestId("sidebar-thread-more");
    expect(more).toHaveClass("hidden", "group-hover:flex");
    fireEvent.click(more, { clientX: 10, clientY: 20 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "thread.pin",
      "thread.rename",
      "thread.referenceInNewChat",
      "thread.openInNewWindow",
      "thread.exportMarkdown",
      "thread.archive",
      "thread.delete",
    ]);
    expect(more).toHaveClass("flex");
    expect(handlers.onSwitch).not.toHaveBeenCalled();
  });

  it("汇总 activityIds 里子对话的状态到本行", () => {
    useChatStore.setState({ interruptedThreadIds: ["kid-1"] });
    renderRow({ activityIds: ["kid-1"] });
    expect(screen.getByTestId("activity-indicator")).toHaveAttribute("data-state", "interrupted");
  });
});
