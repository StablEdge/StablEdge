import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { WorkspaceDrawer } from "../../../components/Layout/workspaceSidebar/WorkspaceDrawer";
import { useChatStore } from "../../../stores/chatStore";
import { useSidebarFolderStore } from "../sidebarFolders/sidebarFolderStore";
import { SidebarSelectionHost } from "./SidebarSelectionHost";
import { useSidebarBatchDeleteStore, useSidebarSelectionStore } from "./sidebarSelectionStore";
import { resetSelectionAnchor } from "./threadRange";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count === undefined ? key : `${key}(${opts.count})`,
  }),
}));

const startContextReferenceDrag = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/contextReferenceDrag", () => ({ startContextReferenceDrag }));

const WS = "ws-1";
const thread = (id: string, title: string, workspaceUuid?: string): Thread => ({
  id,
  title,
  createdAt: 1,
  updatedAt: 1,
  workspaceUuid,
});
// 分组 f1 收 t2、t3；展开后显示顺序：f1[t2, t3] → 根层 t1, t4, t5。
const THREADS: Thread[] = [
  thread("t1", "对话一", WS),
  thread("t2", "对话二", WS),
  thread("t3", "对话三", WS),
  thread("t4", "对话四", WS),
  thread("t5", "对话五", WS),
];
const OTHERS: Thread[] = [thread("g1", "全局一"), thread("g2", "全局二")];

const PROJECT = { isPinned: false, onTogglePin: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };

function renderSidebar(projectThreads: Thread[] = THREADS) {
  const onSwitch = vi.fn();
  const common = {
    expanded: true,
    onToggle: vi.fn(),
    activeThreadId: null,
    onSwitch,
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  };
  const tree = (threads: Thread[]) => (
    <div data-testid="chat-sidebar-scroll">
      <WorkspaceDrawer
        title="项目"
        workspaceUuid={WS}
        threads={threads}
        project={PROJECT}
        {...common}
      />
      <WorkspaceDrawer title="全局" threads={OTHERS} {...common} />
      <SidebarSelectionHost />
    </div>
  );
  const view = render(tree(projectThreads));
  return { onSwitch, rerender: (threads: Thread[]) => view.rerender(tree(threads)) };
}

const titleButton = (title: string) => screen.getByText(title).closest("button")!;
const row = (title: string) =>
  screen.getByText(title).closest<HTMLElement>("[data-testid='sidebar-thread-item']")!;
const click = (title: string, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) =>
  fireEvent.click(titleButton(title), mods);
const shiftClick = (title: string) => click(title, { shiftKey: true });
const selectedIds = () => useSidebarSelectionStore.getState().ids;
const toggleFolder = () => fireEvent.click(screen.getByRole("button", { name: /运维/ }));
const menuLabels = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

describe("侧栏对话 Shift 区间多选（0086）", () => {
  beforeEach(() => {
    startContextReferenceDrag.mockReset();
    useChatStore.setState({ threads: [...THREADS, ...OTHERS] });
    useSidebarFolderStore.setState({
      foldersByWorkspace: {
        [WS]: [{ id: "f1", name: "运维", icon: "bug", color: "danger", pinned: false }],
      },
      folderIdByThread: { t2: "f1", t3: "f1" },
      loaded: true,
    });
    useSidebarSelectionStore.setState({ scope: null, ids: [] });
    useSidebarBatchDeleteStore.setState({ pendingIds: null });
    resetSelectionAnchor();
  });

  it("普通单击定锚点，Shift+点击按显示顺序选中区间且不打开对话；折叠的分组不计入", () => {
    const { onSwitch } = renderSidebar();
    click("对话一");
    expect(onSwitch).toHaveBeenCalledTimes(1);
    shiftClick("对话五");
    expect(selectedIds()).toEqual(["t1", "t4", "t5"]);
    expect(row("对话四")).toHaveAttribute("data-selected", "true");
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("对话二")).toBeNull();
  });

  it("区间跨分组：展开的分组里的对话按显示位置计入", () => {
    renderSidebar();
    toggleFolder();
    click("对话二");
    shiftClick("对话四");
    expect(selectedIds()).toEqual(["t2", "t3", "t1", "t4"]);
  });

  it("分组正在收起（行仍在 DOM 里但 inert / aria-hidden）时不计入区间", () => {
    renderSidebar();
    toggleFolder();
    click("对话五");
    toggleFolder();
    // 收起动画期间组内行还挂着。
    expect(row("对话二").closest("[aria-hidden='true']")).not.toBeNull();
    shiftClick("对话一");
    expect(selectedIds()).toEqual(["t1", "t4", "t5"]);
  });

  it("Ctrl 点击也定锚点；连续 Shift+点击从同一锚点重圈；Ctrl+Shift 在已有选区上追加", () => {
    renderSidebar();
    toggleFolder();
    click("对话三", { ctrlKey: true });
    shiftClick("对话五");
    expect(selectedIds()).toEqual(["t3", "t1", "t4", "t5"]);

    shiftClick("对话二");
    expect(selectedIds()).toEqual(["t2", "t3"]);

    click("对话四", { ctrlKey: true, shiftKey: true });
    expect(selectedIds()).toEqual(["t2", "t3", "t1", "t4"]);
  });

  it("没有锚点、或锚点在别的抽屉时，Shift+点击按 Ctrl 点击处理并改以这一项为锚点", () => {
    const { onSwitch } = renderSidebar();
    shiftClick("对话四");
    expect(selectedIds()).toEqual(["t4"]);
    shiftClick("对话五");
    expect(selectedIds()).toEqual(["t4", "t5"]);

    shiftClick("全局一");
    expect(selectedIds()).toEqual(["g1"]);
    shiftClick("全局二");
    expect(selectedIds()).toEqual(["g1", "g2"]);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("锚点所在行已不在列表里（如被删）：Shift+点击退回切换单项", () => {
    const { rerender } = renderSidebar();
    click("对话一");
    rerender(THREADS.filter((item) => item.id !== "t1"));
    shiftClick("对话五");
    expect(selectedIds()).toEqual(["t5"]);
  });

  it("Shift 选出的区间可直接右键批量操作和整批拖拽", () => {
    renderSidebar();
    click("对话一");
    shiftClick("对话五");

    fireEvent.contextMenu(row("对话四"), { clientX: 10, clientY: 20 });
    expect(menuLabels()).toEqual([
      "thread.createFolder",
      "sidebar.moveToFolder",
      "thread.deleteSelected(3)",
    ]);
    expect(selectedIds()).toEqual(["t1", "t4", "t5"]);

    fireEvent.pointerDown(titleButton("对话五"), { button: 0, clientX: 5, clientY: 5 });
    const [refs] = startContextReferenceDrag.mock.calls.at(-1)!;
    expect(refs.map((ref: { target: string }) => ref.target)).toEqual(["t1", "t4", "t5"]);
  });
});
