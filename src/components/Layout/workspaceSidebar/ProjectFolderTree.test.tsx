import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { ProjectFolderTree } from "./ProjectFolderTree";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const startContextReferenceDrag = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/contextReferenceDrag", () => ({ startContextReferenceDrag }));

const WS = "ws-1";

const THREADS: Thread[] = [
  { id: "thread-1", title: "未分组", createdAt: 1, updatedAt: 4, workspaceUuid: WS },
  { id: "thread-2", title: "组内", createdAt: 2, updatedAt: 3, workspaceUuid: WS },
  {
    id: "thread-3",
    title: "置顶但归组",
    createdAt: 3,
    updatedAt: 2,
    isPinned: true,
    workspaceUuid: WS,
  },
];

const FOLDERS = [
  { id: "f1", name: "运维", icon: "bug" as const, color: "danger" as const, pinned: false },
  { id: "f2", name: "值班", icon: "folder" as const, color: "neutral" as const, pinned: false },
];

function renderTree({ expandedFolders = { f1: true }, folders = FOLDERS } = {}) {
  const handlers = {
    onToggleFolder: vi.fn(),
    onEditFolder: vi.fn(),
    onTogglePinFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    onMoveThread: vi.fn(),
    onDropThreadOnThread: vi.fn(),
    onCreateFolderWith: vi.fn(),
  };
  const rowProps = {
    activeThreadId: null,
    onSwitch: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  };
  render(
    <ProjectFolderTree
      workspaceUuid={WS}
      threads={THREADS}
      folders={folders}
      folderIdByThread={{ "thread-2": "f1", "thread-3": "f1" }}
      expandedFolders={expandedFolders}
      {...handlers}
      rowProps={rowProps}
      threadMeta={undefined}
    />,
  );
  return handlers;
}

/** 按下某行开始拖拽，返回该行交给拖拽引擎的落点解析。 */
function startDragFrom(title: string) {
  const button = screen.getByText(title).closest("button");
  fireEvent.pointerDown(button!, { button: 0, clientX: 5, clientY: 5 });
  return startContextReferenceDrag.mock.calls.at(-1)?.[3].resolveDropTarget as (
    x: number,
    y: number,
  ) => { element: HTMLElement; drop: () => void } | null;
}

describe("ProjectFolderTree", () => {
  const originalElementFromPoint = document.elementFromPoint;
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  it("分组只收非置顶对话，置顶与未分组留在项目根层", () => {
    renderTree();
    const titles = screen.getAllByTestId("sidebar-thread-item").map((item) => item.textContent);
    // 顺序：展开的分组（thread-2）→ 根层（thread-3 置顶优先，thread-1 其次）。
    expect(titles).toEqual(["组内", "置顶但归组", "未分组"]);
  });

  it("置顶分组排在最前并带置顶标记", () => {
    renderTree({ folders: [FOLDERS[0], { ...FOLDERS[1], pinned: true }] });
    const headers = screen.getAllByTestId("sidebar-folder-header");
    expect(headers.map((header) => header.textContent?.includes("值班"))).toEqual([true, false]);
    expect(headers[0].querySelector("[data-testid='sidebar-folder-pinned']")).not.toBeNull();
    expect(headers[1].querySelector("[data-testid='sidebar-folder-pinned']")).toBeNull();
  });

  it("分组右键可编辑 / 置顶 / 删除", async () => {
    const handlers = renderTree();
    const headers = screen.getAllByTestId("sidebar-folder-header");
    fireEvent.contextMenu(headers[0], { clientX: 10, clientY: 20 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "sidebar.folderRename",
      "sidebar.folderPin",
      "sidebar.folderDelete",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.folderRename" }));
    await waitFor(() => expect(handlers.onEditFolder).toHaveBeenCalledWith("f1"));

    fireEvent.contextMenu(headers[0], { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.folderPin" }));
    await waitFor(() => expect(handlers.onTogglePinFolder).toHaveBeenCalledWith("f1"));

    fireEvent.contextMenu(headers[0], { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.folderDelete" }));
    await waitFor(() => expect(handlers.onDeleteFolder).toHaveBeenCalledWith("f1"));
  });

  it("已置顶的分组菜单显示取消置顶", () => {
    renderTree({ folders: [{ ...FOLDERS[0], pinned: true }, FOLDERS[1]] });
    fireEvent.contextMenu(screen.getAllByTestId("sidebar-folder-header")[0], {
      clientX: 10,
      clientY: 20,
    });
    expect(screen.getByRole("menuitem", { name: "sidebar.unpin" })).toBeTruthy();
  });

  it("组内对话可移动到其它分组或移出", async () => {
    const handlers = renderTree();
    const groupThread = screen.getByText("组内").closest("[data-testid='sidebar-thread-item']");
    fireEvent.contextMenu(groupThread!, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.moveToFolder" }));
    await waitFor(() => expect(handlers.onMoveThread).toHaveBeenCalledWith("thread-2", "f2"));

    fireEvent.contextMenu(groupThread!, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.moveOutOfFolder" }));
    await waitFor(() => expect(handlers.onMoveThread).toHaveBeenCalledWith("thread-2", null));
  });

  it("把根层对话拖到分组标题上即移进该组", () => {
    const handlers = renderTree();
    const resolve = startDragFrom("未分组");
    const header = screen.getAllByTestId("sidebar-folder-header")[1];
    document.elementFromPoint = vi.fn(() => header.querySelector("span"));

    const candidate = resolve(10, 10);
    expect(candidate?.element).toBe(header);
    candidate?.drop();
    expect(handlers.onMoveThread).toHaveBeenCalledWith("thread-1", "f2");
  });

  it("把根层对话拖到组内对话上即移进对方的组；拖到根层对话上弹窗建组", () => {
    const handlers = renderTree();
    const resolve = startDragFrom("未分组");

    const groupRow = screen
      .getByText("组内")
      .closest<HTMLElement>("[data-testid='sidebar-thread-item']");
    document.elementFromPoint = vi.fn(() => groupRow);
    resolve(10, 10)?.drop();
    expect(handlers.onMoveThread).toHaveBeenCalledWith("thread-1", "f1");
    expect(handlers.onDropThreadOnThread).not.toHaveBeenCalled();

    const resolveFromGroup = startDragFrom("组内");
    const rootRow = screen
      .getByText("未分组")
      .closest<HTMLElement>("[data-testid='sidebar-thread-item']");
    document.elementFromPoint = vi.fn(() => rootRow);
    // 组内对话拖到根层对话上：对方没有分组 → 弹窗新建（两条一起放进去）。
    resolveFromGroup(10, 10)?.drop();
    expect(handlers.onDropThreadOnThread).toHaveBeenCalledWith("thread-2", "thread-1");
  });

  it("置顶对话固定在根层，拖拽时不给分组落点", () => {
    renderTree();
    const resolve = startDragFrom("置顶但归组");
    document.elementFromPoint = vi.fn(() => screen.getAllByTestId("sidebar-folder-header")[1]);
    expect(resolve(10, 10)).toBeNull();
  });
});
