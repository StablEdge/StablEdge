import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Thread } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { SidebarContextMenu } from "./SidebarContextMenu";
import { SidebarActiveDrawerContext } from "./sidebarCurrentBlock";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.pin": "置顶",
        "sidebar.rename": "重命名",
        "sidebar.deleteProject": "删除项目…",
        "sidebar.archiveProject": "归档项目",
        "sidebar.restoreProject": "恢复项目",
        "sidebar.markAllRead": "全部标为已读",
        "sidebar.newConversation": "新建对话",
      })[key] ?? key,
  }),
}));

vi.mock("../SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

type DrawerProps = ComponentProps<typeof WorkspaceDrawer>;

const THREAD: Thread = { id: "t1", title: "一", createdAt: 1, updatedAt: 1 } as Thread;

const PROJECT = {
  isPinned: false,
  onTogglePin: vi.fn(),
  onRename: vi.fn(),
  onDelete: vi.fn(),
};

function renderDrawer(props: Partial<DrawerProps> = {}, activeKey: string | null = null) {
  return render(
    <SidebarActiveDrawerContext.Provider value={activeKey}>
      <WorkspaceDrawer
        title="支付联调"
        expanded={false}
        onToggle={vi.fn()}
        threads={[THREAD]}
        activeThreadId={null}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        {...props}
      />
    </SidebarActiveDrawerContext.Provider>,
  );
}

function openHeaderMenu() {
  fireEvent.contextMenu(screen.getByTestId("workspace-drawer-header"), {
    clientX: 40,
    clientY: 60,
  });
}

function menuItemLabels(): string[] {
  return screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
}

beforeEach(() => {
  useChatStore.setState({ completedUnreadThreadIds: [], interruptedThreadIds: [] });
});

describe("项目菜单：归档 / 恢复 / 删除", () => {
  it("未归档项目：「归档项目」紧挨在「删除项目…」前", async () => {
    const onArchive = vi.fn();
    renderDrawer({ project: { ...PROJECT, onArchive } });
    openHeaderMenu();
    expect(menuItemLabels()).toEqual(["置顶", "重命名", "归档项目", "删除项目…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "归档项目" }));
    await waitFor(() => expect(onArchive).toHaveBeenCalledTimes(1));
  });

  it("暂留的已归档项目：菜单换成「恢复项目」，标题后带附注", async () => {
    const onRestore = vi.fn();
    renderDrawer({
      project: { ...PROJECT, onRestore },
      titleNote: "· 已归档，切走后隐藏",
      className: "opacity-[.62]",
    });
    expect(screen.getByTestId("workspace-drawer-note").textContent).toBe("· 已归档，切走后隐藏");
    expect(screen.getByTestId("workspace-drawer").className).toContain("opacity-[.62]");
    openHeaderMenu();
    expect(menuItemLabels()).toEqual(["置顶", "重命名", "恢复项目", "删除项目…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "恢复项目" }));
    await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1));
  });
});

describe("全部标为已读（项目右键）", () => {
  it("抽屉里有未读才出现，点了清掉这些对话的蓝点与红点", async () => {
    useChatStore.setState({ completedUnreadThreadIds: ["t1", "other"], interruptedThreadIds: [] });
    renderDrawer({ project: PROJECT, onCreateThread: vi.fn() });
    openHeaderMenu();
    expect(menuItemLabels()).toContain("全部标为已读");
    fireEvent.click(screen.getByRole("menuitem", { name: "全部标为已读" }));
    await waitFor(() =>
      expect(useChatStore.getState().completedUnreadThreadIds).toEqual(["other"]),
    );
  });

  it("没有未读时不出现", () => {
    renderDrawer({ project: PROJECT });
    openHeaderMenu();
    expect(menuItemLabels()).not.toContain("全部标为已读");
  });
});

describe("当前块整块高亮", () => {
  it("项目抽屉按 uuid 匹配当前抽屉 key", () => {
    renderDrawer({ project: PROJECT, workspaceUuid: "ws-a" }, "ws-a");
    expect(screen.getByTestId("workspace-drawer").dataset.current).toBe("true");
  });

  it("全局 / CI/CD 抽屉按 drawerKey 匹配", () => {
    renderDrawer({ drawerKey: "global" }, "global");
    expect(screen.getByTestId("workspace-drawer").dataset.current).toBe("true");
  });

  it("不是当前块、或没有当前对话时不高亮", () => {
    const { unmount } = renderDrawer({ project: PROJECT, workspaceUuid: "ws-a" }, "ws-b");
    expect(screen.getByTestId("workspace-drawer").dataset.current).toBeUndefined();
    unmount();
    renderDrawer({ drawerKey: "global" }, null);
    expect(screen.getByTestId("workspace-drawer").dataset.current).toBeUndefined();
  });
});

describe("菜单项置灰", () => {
  it("aria-disabled + 悬停说明，点击不触发", () => {
    const onSelect = vi.fn();
    render(
      <SidebarContextMenu
        anchor={{ x: 10, y: 10 }}
        onClose={vi.fn()}
        entries={[
          {
            key: "archive",
            icon: null,
            label: "归档对话",
            onSelect,
            disabled: true,
            title: "正在运行",
          },
        ]}
      />,
    );
    const item = screen.getByRole("menuitem", { name: "归档对话" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("title")).toBe("正在运行");
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
