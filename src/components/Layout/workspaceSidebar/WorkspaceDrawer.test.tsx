import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Thread } from "../../../entities/chat/types";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.pin": "置顶",
        "sidebar.unpin": "取消置顶",
        "sidebar.rename": "重命名",
        "sidebar.deleteProject": "删除项目",
        "sidebar.newConversation": "新建对话",
        "sidebar.emptyThreads": "暂无对话",
        "sidebar.loadMoreThreads": "加载更多",
        "sidebar.loadMoreThreadsCount": "加载更多对话",
        "sidebar.collapseThreads": "收起到最近 6 条",
        "sidebar.compositeProject": "多项目联调组",
        "sidebar.compositeEditMembers": "编辑成员项目",
        "sidebar.convertToComposite": "转换为联调组",
        "sidebar.editSshConnection": "编辑 SSH 连接",
        "thread.running": "正在运行",
        "relocate.folderMissing": "找不到项目文件夹",
        "relocate.alertTooltip": "找不到项目文件夹，点此重新定位",
        "relocate.menu": "重新定位项目文件夹…",
      })[key] ?? key,
  }),
}));

vi.mock("../SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

const PROJECT = {
  isPinned: false,
  onTogglePin: vi.fn(),
  onRename: vi.fn(),
  onDelete: vi.fn(),
};

type DrawerProject = NonNullable<ComponentProps<typeof WorkspaceDrawer>["project"]>;

function renderDrawer(project: DrawerProject = PROJECT) {
  return render(
    <WorkspaceDrawer
      title="支付联调"
      expanded={false}
      onToggle={vi.fn()}
      threads={[]}
      activeThreadId={null}
      onCreateThread={vi.fn()}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      project={project}
    />,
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

describe("WorkspaceDrawer 项目行", () => {
  it("行内只常驻新建对话加号，其余操作右键才弹出菜单", async () => {
    renderDrawer();
    expect(screen.queryAllByRole("button", { name: /置顶|重命名|删除项目/ })).toEqual([]);
    expect(screen.getByTestId("workspace-drawer-new-thread")).toHaveAttribute("title", "新建对话");
    expect(screen.queryByRole("menu")).toBeNull();

    openHeaderMenu();
    expect(menuItemLabels()).toEqual(["新建对话", "置顶", "重命名", "删除项目"]);

    fireEvent.click(screen.getByRole("menuitem", { name: "删除项目" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(PROJECT.onDelete).toHaveBeenCalledTimes(1));
  });

  it("点加号新建对话且不折叠 / 展开项目", () => {
    const onCreateThread = vi.fn();
    const onToggle = vi.fn();
    render(
      <WorkspaceDrawer
        title="支付联调"
        expanded={false}
        onToggle={onToggle}
        threads={[]}
        activeThreadId={null}
        onCreateThread={onCreateThread}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        project={PROJECT}
      />,
    );

    fireEvent.click(screen.getByTestId("workspace-drawer-new-thread"));

    expect(onCreateThread).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("菜单里的重命名进入行内编辑", async () => {
    renderDrawer();
    openHeaderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    expect(await screen.findByDisplayValue("支付联调")).toBeTruthy();
  });

  it("联调组多一个编辑成员入口，普通项目没有", async () => {
    const onEditMembers = vi.fn();
    const { unmount } = renderDrawer({ ...PROJECT, composite: { members: null, onEditMembers } });
    openHeaderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑成员项目" }));
    await waitFor(() => expect(onEditMembers).toHaveBeenCalledTimes(1));
    unmount();

    renderDrawer();
    openHeaderMenu();
    expect(menuItemLabels()).not.toContain("编辑成员项目");
  });

  it("远程项目提供编辑 SSH 连接入口，本地项目没有", async () => {
    const onEditConnection = vi.fn();
    const { unmount } = renderDrawer({
      ...PROJECT,
      remote: { status: null, onEditConnection },
    });
    openHeaderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑 SSH 连接" }));
    await waitFor(() => expect(onEditConnection).toHaveBeenCalledTimes(1));
    unmount();

    renderDrawer();
    openHeaderMenu();
    expect(menuItemLabels()).not.toContain("编辑 SSH 连接");
  });

  it("本地项目提供转换为联调组入口", async () => {
    const onConvertToComposite = vi.fn();
    const { unmount } = renderDrawer({ ...PROJECT, onConvertToComposite });
    openHeaderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "转换为联调组" }));
    await waitFor(() => expect(onConvertToComposite).toHaveBeenCalledTimes(1));
    unmount();

    renderDrawer();
    openHeaderMenu();
    expect(menuItemLabels()).not.toContain("转换为联调组");
  });

  it("不可访问项目保留在侧栏并显示警告", () => {
    renderDrawer({ ...PROJECT, availability: "unavailable" });

    expect(screen.getByLabelText("找不到项目文件夹")).toBeTruthy();
    expect(screen.getByText("支付联调")).toBeTruthy();
  });

  it("可重定位时感叹号是按钮：点了重新定位、不展开；菜单也有入口", async () => {
    const onRelocate = vi.fn();
    const onToggle = vi.fn();
    render(
      <WorkspaceDrawer
        title="支付联调"
        expanded={false}
        onToggle={onToggle}
        threads={[]}
        activeThreadId={null}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        project={{ ...PROJECT, availability: "unavailable", onRelocate }}
      />,
    );

    const alert = screen.getByTestId("workspace-relocate-alert");
    expect(alert).toHaveAttribute("title", "找不到项目文件夹，点此重新定位");
    fireEvent.click(alert);
    expect(onRelocate).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();

    openHeaderMenu();
    expect(menuItemLabels()[0]).toBe("重新定位项目文件夹…");
    fireEvent.click(screen.getByRole("menuitem", { name: "重新定位项目文件夹…" }));
    await waitFor(() => expect(onRelocate).toHaveBeenCalledTimes(2));
  });

  it("待恢复分组不提供新建对话入口", () => {
    render(
      <WorkspaceDrawer
        title="待恢复对话"
        expanded
        threads={[]}
        activeThreadId={null}
        onToggle={vi.fn()}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByTestId("workspace-drawer-header"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByTestId("workspace-drawer-new-thread")).toBeNull();
  });

  it("项目内存在流式对话时在项目行右侧显示运行标识", () => {
    render(
      <WorkspaceDrawer
        title="支付联调"
        expanded={false}
        threads={[]}
        activeThreadId={null}
        onToggle={vi.fn()}
        onCreateThread={vi.fn()}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        isRunning
        project={PROJECT}
      />,
    );

    expect(screen.getByLabelText("正在运行")).toHaveClass("animate-spin", "text-fg-muted");
  });

  it("加载更多与对话行同列（低抽屉头一级 + 图标格 + gap-3），每次多 10 条，全部展开后可收起", () => {
    const threads: Thread[] = Array.from({ length: 7 }, (_, index) => ({
      id: `thread-${index}`,
      title: `对话 ${index}`,
      createdAt: index,
      updatedAt: index,
    }));
    render(
      <WorkspaceDrawer
        title="全局"
        expanded
        onToggle={vi.fn()}
        threads={threads}
        activeThreadId={null}
        onCreateThread={vi.fn()}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
      />,
    );

    expect(screen.getAllByText(/^对话 \d+$/)).toHaveLength(6);
    const loadMore = screen.getByRole("button", { name: "加载更多对话" });
    expect(loadMore).toHaveClass("pl-sidebar-indent-1", "gap-3", "text-caption", "text-fg-muted");
    expect(loadMore).not.toHaveClass("bg-[var(--titlebar-search-bg)]");

    fireEvent.click(loadMore);
    expect(screen.getAllByText(/^对话 \d+$/)).toHaveLength(7);
    expect(screen.queryByTestId("sidebar-load-more")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-collapse-threads"));
    expect(screen.getAllByText(/^对话 \d+$/)).toHaveLength(6);
  });

  it("抽屉头：标题旁不再画展开箭头，展开 / 收起靠文件夹图标表示，数量口径不变", () => {
    const { container, rerender } = renderDrawer();
    expect(container.querySelector(".lucide-chevron-right")).toBeNull();
    expect(screen.getByTestId("drawer-icon-cell").querySelector(".lucide-folder")).not.toBeNull();
    expect(screen.getByTestId("workspace-drawer-count")).toHaveTextContent("(0)");
    expect(screen.getByTestId("workspace-drawer-header").firstElementChild).toHaveClass(
      "pl-3",
      "gap-3",
      "text-caption",
    );

    rerender(
      <WorkspaceDrawer
        title="支付联调"
        expanded
        onToggle={vi.fn()}
        threads={[]}
        activeThreadId={null}
        onCreateThread={vi.fn()}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        project={PROJECT}
      />,
    );
    expect(
      screen.getByTestId("drawer-icon-cell").querySelector(".lucide-folder-open"),
    ).not.toBeNull();
  });

  it("非项目抽屉（全局）用对话图标，仍保留「＋」", () => {
    render(
      <WorkspaceDrawer
        title="全局"
        expanded={false}
        onToggle={vi.fn()}
        threads={[]}
        activeThreadId={null}
        onCreateThread={vi.fn()}
        onSwitch={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
      />,
    );
    expect(
      screen.getByTestId("drawer-icon-cell").querySelector(".lucide-messages-square"),
    ).not.toBeNull();
    expect(screen.getByTestId("workspace-drawer-new-thread")).toBeTruthy();
  });
});
