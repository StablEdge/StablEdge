import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { useSidebarFolderStore } from "../../features/chat/sidebarFolders/sidebarFolderStore";
import { useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { ChatSidebarFloatingLayer } from "./ChatSidebarFloatingLayer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.newFolder": "新建分组",
        "sidebar.folderNamePlaceholder": "分组名称",
        "sidebar.folderModal.createTitle": "新建分组",
        "sidebar.folderModal.save": "保存",
        "sidebar.folderModal.cancel": "取消",
      })[key] ?? key,
  }),
}));

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => {},
}));

vi.mock("./SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

// 抽屉里只放一个项目抽屉：创建分组模态就挂在它下面，与真实 ChatSidebar 的归属一致。
vi.mock("./workspaceSidebar/ChatSidebar", async () => {
  const { WorkspaceDrawer } = await import("./workspaceSidebar/WorkspaceDrawer");
  const noop = () => {};
  return {
    ChatSidebar: () => (
      <WorkspaceDrawer
        title="支付联调"
        workspaceUuid="ws-1"
        expanded
        onToggle={noop}
        threads={[]}
        activeThreadId={null}
        onSwitch={noop}
        onDelete={noop}
        onRename={noop}
        onTogglePin={noop}
        project={{ isPinned: false, onTogglePin: noop, onRename: noop, onDelete: noop }}
      />
    ),
  };
});

/** 悬浮卡片：`onPointerEnter / onPointerLeave` 挂在它上面。 */
function floatingCard(): HTMLElement {
  return screen
    .getByTestId("workspace-drawer-header")
    .closest(".pointer-events-auto") as HTMLElement;
}

function hoverOpenAndStartCreateFolder(): HTMLInputElement {
  render(<ChatSidebarFloatingLayer activeTab="chat" setActiveTab={vi.fn()} />);
  fireEvent.contextMenu(screen.getByTestId("workspace-drawer-header"), {
    clientX: 10,
    clientY: 20,
  });
  fireEvent.click(screen.getByRole("menuitem", { name: "新建分组" }));
  // 菜单项延后一拍执行 onSelect，并短暂锁住抽屉；两段都跑完再看模态自身的锁。
  act(() => vi.advanceTimersByTime(1000));
  return screen.getByPlaceholderText("分组名称") as HTMLInputElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  useSidebarFloatingStore.setState({ pinned: false, railVisible: true, hovering: true, holds: 0 });
  // 分组镜像当作已从宿主拉过：这里只测抽屉与模态的锁，不碰宿主。
  useSidebarFolderStore.setState({ foldersByWorkspace: {}, folderIdByThread: {}, loaded: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("悬停划出的抽屉里打开创建分组", () => {
  it("连续输入时模态不关闭、输入完整；指针离开抽屉后模态仍在", () => {
    const input = hoverOpenAndStartCreateFolder();

    let typed = "";
    for (const char of "测试分组") {
      typed += char;
      fireEvent.change(input, { target: { value: typed } });
      // 打字时系统会隐藏指针，卡片随之收到 pointerleave。
      fireEvent.pointerLeave(floatingCard());
      act(() => vi.advanceTimersByTime(500));
    }

    expect(screen.getByPlaceholderText("分组名称")).toHaveValue("测试分组");

    fireEvent.pointerLeave(floatingCard());
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByPlaceholderText("分组名称")).toHaveValue("测试分组");
    expect(screen.getByTestId("workspace-drawer-header")).toBeTruthy();
  });

  it("模态关闭后指针离开，抽屉按原逻辑收起", () => {
    hoverOpenAndStartCreateFolder();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByPlaceholderText("分组名称")).toBeNull();
    expect(useSidebarFloatingStore.getState().holds).toBe(0);

    fireEvent.pointerLeave(floatingCard());
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId("workspace-drawer-header")).toBeNull();
  });
});
