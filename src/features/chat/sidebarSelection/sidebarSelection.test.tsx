import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { WorkspaceDrawer } from "../../../components/Layout/workspaceSidebar/WorkspaceDrawer";
import { useChatStore } from "../../../stores/chatStore";
import { useSidebarFolderStore } from "../sidebarFolders/sidebarFolderStore";
import { seedFolders } from "../sidebarFolders/sidebarFolderTestHost";
import { SidebarSelectionHost } from "./SidebarSelectionHost";
import { useSidebarBatchDeleteStore, useSidebarSelectionStore } from "./sidebarSelectionStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count === undefined ? key : `${key}(${opts.count})`,
  }),
}));

const startContextReferenceDrag = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/contextReferenceDrag", () => ({ startContextReferenceDrag }));
vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("../sidebarFolders/sidebarFolderTestHost");
  return host.fakeFolderApi;
});

const WS = "ws-1";
const THREADS: Thread[] = [
  { id: "t1", title: "对话一", createdAt: 1, updatedAt: 5, workspaceUuid: WS },
  { id: "t2", title: "对话二", createdAt: 2, updatedAt: 4, workspaceUuid: WS },
  { id: "t3", title: "对话三", createdAt: 3, updatedAt: 3, workspaceUuid: WS },
];

const PROJECT = { isPinned: false, onTogglePin: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };

function renderSidebar() {
  const onSwitch = vi.fn();
  render(
    <div data-testid="chat-sidebar-scroll">
      <WorkspaceDrawer
        title="项目"
        workspaceUuid={WS}
        expanded
        onToggle={vi.fn()}
        threads={THREADS}
        activeThreadId={null}
        onSwitch={onSwitch}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onTogglePin={vi.fn()}
        project={PROJECT}
      />
      <div data-testid="sidebar-blank">blank</div>
      <SidebarSelectionHost />
    </div>,
  );
  return { onSwitch };
}

const titleButton = (title: string) => screen.getByText(title).closest("button")!;
const row = (title: string) =>
  screen.getByText(title).closest<HTMLElement>("[data-testid='sidebar-thread-item']")!;
const ctrlClick = (title: string) => fireEvent.click(titleButton(title), { ctrlKey: true });
const selectedIds = () => useSidebarSelectionStore.getState().ids;
const openMenu = (title: string) => fireEvent.contextMenu(row(title), { clientX: 10, clientY: 20 });
const menuLabels = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

async function saveFolderNamed(name: string) {
  const input = await screen.findByPlaceholderText("sidebar.folderNamePlaceholder");
  fireEvent.change(input, { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "sidebar.folderModal.save" }));
}

function folderNamed(name: string) {
  return useSidebarFolderStore.getState().foldersByWorkspace[WS]?.find((f) => f.name === name);
}

describe("侧栏对话多选与分组", () => {
  const deleteThread = vi.fn(async (_id: string) => undefined);
  const originalElementFromPoint = document.elementFromPoint;

  beforeEach(() => {
    deleteThread.mockReset();
    deleteThread.mockImplementation(async () => undefined);
    startContextReferenceDrag.mockReset();
    useChatStore.setState({ threads: THREADS, deleteThread });
    seedFolders(
      {
        foldersByWorkspace: {
          [WS]: [{ id: "f1", name: "运维", icon: "bug", color: "danger", pinned: false }],
        },
        folderIdByThread: {},
      },
      useSidebarFolderStore,
    );
    useSidebarSelectionStore.setState({ scope: null, ids: [] });
    useSidebarBatchDeleteStore.setState({ pendingIds: null });
  });

  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  it("右键单个对话「创建分组」：弹窗确认后新分组里放进这条对话", async () => {
    renderSidebar();
    openMenu("对话一");
    expect(menuLabels()).toContain("thread.createFolder");
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.createFolder" }));
    await saveFolderNamed("新组");

    await waitFor(() => expect(folderNamed("新组")).toBeTruthy());
    const folderId = folderNamed("新组")!.id;
    // 分组 id 由宿主发：建好以后才把对话放进去。
    await waitFor(() =>
      expect(useSidebarFolderStore.getState().folderIdByThread).toEqual({ t1: folderId }),
    );
  });

  it("Ctrl+点击切换选中且不打开对话，选中行带选中标记", () => {
    const { onSwitch } = renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    expect(selectedIds()).toEqual(["t1", "t2"]);
    expect(row("对话一")).toHaveAttribute("data-selected", "true");
    expect(row("对话一").className).toContain("bg-chat-selected");
    expect(row("对话三")).not.toHaveAttribute("data-selected");

    ctrlClick("对话一");
    expect(selectedIds()).toEqual(["t2"]);
    expect(row("对话一")).not.toHaveAttribute("data-selected");
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("普通点击清除多选并打开对话", () => {
    const { onSwitch } = renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    fireEvent.click(titleButton("对话三"));
    expect(selectedIds()).toEqual([]);
    expect(onSwitch).toHaveBeenCalledWith("t3");
  });

  it("按 Esc 取消多选", () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(selectedIds()).toEqual([]);
  });

  it("单击列表空白处取消多选", () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    fireEvent.click(screen.getByTestId("sidebar-blank"));
    expect(selectedIds()).toEqual([]);
  });

  it("多选后拖进已有分组：选中的对话一起移入", () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    fireEvent.pointerDown(titleButton("对话二"), { button: 0, clientX: 5, clientY: 5 });

    const [refs, , , options] = startContextReferenceDrag.mock.calls.at(-1)!;
    expect(refs.map((ref: { target: string }) => ref.target)).toEqual(["t1", "t2"]);
    const header = screen.getByTestId("sidebar-folder-header");
    document.elementFromPoint = vi.fn(() => header);
    const candidate = options.resolveDropTarget(10, 10);
    expect(candidate?.element).toBe(header);
    act(() => candidate.drop());

    expect(useSidebarFolderStore.getState().folderIdByThread).toEqual({ t1: "f1", t2: "f1" });
  });

  it("多选时右键只显示批量项；「创建分组」把选中的都放进新分组", async () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话三");
    openMenu("对话三");
    expect(menuLabels()).toEqual([
      "thread.createFolder",
      "sidebar.moveToFolder",
      "thread.deleteSelected(2)",
    ]);
    expect(screen.queryByRole("menuitem", { name: "thread.rename" })).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "thread.createFolder" }));
    await saveFolderNamed("批量组");
    await waitFor(() => expect(folderNamed("批量组")).toBeTruthy());
    const folderId = folderNamed("批量组")!.id;
    await waitFor(() =>
      expect(useSidebarFolderStore.getState().folderIdByThread).toEqual({
        t1: folderId,
        t3: folderId,
      }),
    );
    expect(selectedIds()).toEqual([]);
  });

  it("右键未选中的行：清掉选区并弹单条菜单", () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    openMenu("对话三");
    expect(menuLabels()).toContain("thread.rename");
    expect(selectedIds()).toEqual([]);
  });

  it("多选删除：确认框写明数量，取消不删", async () => {
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    ctrlClick("对话三");
    openMenu("对话二");
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.deleteSelected(3)" }));

    expect(await screen.findByText("thread.deleteSelectedConfirm(3)")).toBeTruthy();
    // 标题栏关闭钮与「取消」同名：点文字是「取消」的那个。
    const cancel = screen
      .getAllByRole("button", { name: "files.menu.cancel" })
      .find((button) => button.textContent === "files.menu.cancel");
    fireEvent.click(cancel!);
    await waitFor(() => expect(screen.queryByText("thread.deleteSelectedConfirm(3)")).toBeNull());
    expect(deleteThread).not.toHaveBeenCalled();
    expect(selectedIds()).toEqual(["t1", "t2", "t3"]);
  });

  it("多选删除：确认后逐个调用删除，失败项留在选区并提示", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    deleteThread.mockImplementation(async (id: string) => {
      if (id === "t2") throw new Error("boom");
    });
    renderSidebar();
    ctrlClick("对话一");
    ctrlClick("对话二");
    openMenu("对话一");
    fireEvent.click(screen.getByRole("menuitem", { name: "thread.deleteSelected(2)" }));

    const dialog = (await screen.findByText("thread.deleteSelectedConfirm(2)")).closest(
      "[role='dialog']",
    ) as HTMLElement | null;
    const scope = dialog ? within(dialog) : screen;
    fireEvent.click(scope.getByRole("button", { name: "files.menu.delete" }));

    await waitFor(() => expect(deleteThread).toHaveBeenCalledTimes(2));
    expect(deleteThread.mock.calls.map(([id]) => id)).toEqual(["t1", "t2"]);
    await waitFor(() => expect(alert).toHaveBeenCalledWith("thread.deleteSelectedFailed(1)"));
    expect(selectedIds()).toEqual(["t2"]);
    alert.mockRestore();
  });
});
