import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { useSidebarFolderStore } from "../../../features/chat/sidebarFolders/sidebarFolderStore";
import {
  fakeFolderHost,
  seedFolders,
} from "../../../features/chat/sidebarFolders/sidebarFolderTestHost";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("../../../features/chat/sidebarFolders/sidebarFolderTestHost");
  return host.fakeFolderApi;
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.newFolder": "新建分组",
        "sidebar.folderNamePlaceholder": "分组名称",
        "sidebar.folderRename": "编辑分组",
        "sidebar.folderDelete": "删除分组",
        "sidebar.folderEmpty": "这个分组还没有对话",
        "sidebar.emptyThreads": "暂无对话",
        "sidebar.loadMoreThreads": "加载更多",
        "sidebar.newConversation": "新建对话",
        "sidebar.folderModal.createTitle": "新建分组",
        "sidebar.folderModal.editTitle": "编辑分组",
        "sidebar.folderModal.name": "名称",
        "sidebar.folderModal.icon": "图标",
        "sidebar.folderModal.color": "颜色",
        "sidebar.folderModal.seedHint": "把「{{names}}」放进这个分组",
        "sidebar.folderModal.save": "保存",
        "sidebar.folderModal.cancel": "取消",
        "thread.running": "正在运行",
      })[key] ?? key,
  }),
}));

vi.mock("../SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

const THREADS: Thread[] = [
  { id: "thread-1", title: "未分组对话", createdAt: 1, updatedAt: 2, workspaceUuid: "ws-1" },
  { id: "thread-2", title: "组内对话", createdAt: 2, updatedAt: 1, workspaceUuid: "ws-1" },
];

const PROJECT = {
  isPinned: false,
  onTogglePin: vi.fn(),
  onRename: vi.fn(),
  onDelete: vi.fn(),
};

function renderDrawer() {
  return render(
    <WorkspaceDrawer
      title="支付联调"
      workspaceUuid="ws-1"
      expanded
      onToggle={vi.fn()}
      threads={THREADS}
      activeThreadId={null}
      onCreateThread={vi.fn()}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      project={PROJECT}
    />,
  );
}

describe("WorkspaceDrawer 分组", () => {
  beforeEach(() => {
    seedFolders(
      {
        foldersByWorkspace: {
          "ws-1": [{ id: "f1", name: "运维", icon: "bug", color: "danger", pinned: false }],
        },
        folderIdByThread: { "thread-2": "f1" },
      },
      useSidebarFolderStore,
    );
  });

  it("项目抽屉里渲染分组，归组的对话不再出现在根层", () => {
    renderDrawer();
    expect(screen.getByTestId("sidebar-folder-header")).toBeTruthy();
    expect(screen.getByText("运维")).toBeTruthy();
    // 分组默认收起：组内对话不挂载，根层只有未分组的那条。
    expect(screen.queryByText("组内对话")).toBeNull();
    expect(screen.getByText("未分组对话")).toBeTruthy();

    fireEvent.click(screen.getByText("运维"));
    expect(screen.getByText("组内对话")).toBeTruthy();
  });

  it("项目标题与分组标题都标成拖拽落点（移回根层 / 移进分组）", () => {
    renderDrawer();
    const projectHeader = screen.getByTestId("workspace-drawer-header");
    expect(projectHeader.getAttribute("data-sidebar-drop")).toBe("root");
    expect(projectHeader.getAttribute("data-workspace-uuid")).toBe("ws-1");

    const folderHeader = screen.getByTestId("sidebar-folder-header");
    expect(folderHeader.getAttribute("data-sidebar-drop")).toBe("folder");
    expect(folderHeader.getAttribute("data-folder-id")).toBe("f1");
    expect(folderHeader.getAttribute("data-workspace-uuid")).toBe("ws-1");
  });

  it("项目右键「新建分组」打开模态，保存后写进宿主", async () => {
    renderDrawer();
    fireEvent.contextMenu(screen.getByTestId("workspace-drawer-header"), {
      clientX: 10,
      clientY: 20,
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "新建分组" }));

    const input = await screen.findByPlaceholderText("分组名称");
    fireEvent.change(input, { target: { value: "值班" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      const folders = useSidebarFolderStore.getState().foldersByWorkspace["ws-1"];
      expect(folders.map((folder) => folder.name)).toEqual(["运维", "值班"]);
    });
    expect(fakeFolderHost.calls).toContain("create ws-1 值班");
  });
});
