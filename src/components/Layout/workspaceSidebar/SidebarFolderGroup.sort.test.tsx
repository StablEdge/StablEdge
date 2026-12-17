/**
 * 0051：项目内分组整组拖动换位。复用项目排序的指针状态机，这里验证接线：
 * 手柄 / 范围标记、落点写进分组 store、置顶段独立、Esc 取消、吞掉松手 click、与对话拖拽互斥。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import {
  SIDEBAR_FOLDER_SORT_HANDLE_ATTR,
  SIDEBAR_FOLDER_SORT_ITEM_ATTR,
  SIDEBAR_FOLDER_SORT_LIST_ATTR,
} from "../../../features/chat/sidebarFolders/constants";
import {
  useSidebarFolderStore,
  type SidebarFolder,
} from "../../../features/chat/sidebarFolders/sidebarFolderStore";
import {
  fakeFolderHost,
  seedFolders,
} from "../../../features/chat/sidebarFolders/sidebarFolderTestHost";
import {
  SIDEBAR_DRAG_KIND,
  WORKSPACE_SORT_LINE_TEST_ID,
} from "../../../features/workspace-order/constants";
import {
  activeSidebarDrag,
  claimSidebarDrag,
} from "../../../features/workspace-order/sidebarDragSession";
import { WorkspaceDrawer } from "./WorkspaceDrawer";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../api/sidebarFolders", async () => {
  const host = await import("../../../features/chat/sidebarFolders/sidebarFolderTestHost");
  return host.fakeFolderApi;
});
vi.mock("../SidebarThreadItem", () => ({
  SidebarThreadItem: ({ thread }: { thread: Thread }) => <div>{thread.title}</div>,
}));

const WS = "ws-1";
const ROW = 20;
const folder = (id: string, pinned = false): SidebarFolder => ({
  id,
  name: `组${id}`,
  icon: "bug",
  color: "danger",
  pinned,
});
// 显示顺序：置顶 p → a → b → c；第 i 个分组标题中线在 y = i*20 + 10。
const FOLDERS = [folder("a"), folder("p", true), folder("b"), folder("c")];
const DISPLAY = ["p", "a", "b", "c"];
const THREADS: Thread[] = [
  { id: "t1", title: "对话一", createdAt: 1, updatedAt: 1, workspaceUuid: WS },
];

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 200,
    width: 200,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

function renderDrawer() {
  render(
    <WorkspaceDrawer
      title="项目"
      workspaceUuid={WS}
      expanded
      onToggle={vi.fn()}
      threads={THREADS}
      activeThreadId={null}
      onSwitch={vi.fn()}
      onDelete={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      project={{ isPinned: false, onTogglePin: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() }}
    />,
  );
  const body = screen.getByTestId("workspace-drawer-body");
  body.getBoundingClientRect = () => rect(0, ROW * DISPLAY.length);
  DISPLAY.forEach((id, index) => {
    const block = body.querySelector<HTMLElement>(`[${SIDEBAR_FOLDER_SORT_ITEM_ATTR}="${id}"]`)!;
    const handle = body.querySelector<HTMLElement>(`[${SIDEBAR_FOLDER_SORT_HANDLE_ATTR}="${id}"]`)!;
    block.getBoundingClientRect = () => rect(index * ROW, ROW);
    handle.getBoundingClientRect = () => rect(index * ROW, ROW);
  });
  return body;
}

const header = (id: string) =>
  document.querySelector<HTMLElement>(`[${SIDEBAR_FOLDER_SORT_HANDLE_ATTR}="${id}"]`)!;
const storedOrder = () => useSidebarFolderStore.getState().foldersByWorkspace[WS].map((f) => f.id);
const shownOrder = () =>
  screen
    .getAllByTestId("sidebar-folder-group")
    .map((el) => el.getAttribute(SIDEBAR_FOLDER_SORT_ITEM_ATTR));
const sortLine = () => document.querySelector(`[data-testid="${WORKSPACE_SORT_LINE_TEST_ID}"]`);
const pointer = (type: string, y: number) =>
  act(() => {
    window.dispatchEvent(new MouseEvent(type, { clientX: 0, clientY: y }));
  });
const pressHeader = (id: string) => {
  const index = DISPLAY.indexOf(id);
  fireEvent.pointerDown(header(id), { button: 0, clientX: 0, clientY: index * ROW + 10 });
};

describe("分组整组拖动换位（0051）", () => {
  beforeEach(() => {
    seedFolders(
      { foldersByWorkspace: { [WS]: FOLDERS }, folderIdByThread: {} },
      useSidebarFolderStore,
    );
  });
  afterEach(() => {
    pointer("pointerup", 0);
    // 用掉可能还挂着的「吞松手 click」监听（Esc 取消后松手也会挂一个），免得吞掉下一个用例的点击。
    window.dispatchEvent(new MouseEvent("click"));
  });

  it("项目抽屉内容区是排序范围，每个分组整块与标题行分别打标记", () => {
    const body = renderDrawer();
    expect(body).toHaveAttribute(SIDEBAR_FOLDER_SORT_LIST_ATTR, WS);
    expect(shownOrder()).toEqual(DISPLAY);
    expect(header("a")).toHaveAttribute("data-testid", "sidebar-folder-header");
  });

  it("拖分组标题越过别的分组：画插入线，松手写入新顺序，界面随之换位；松手 click 不展开分组", () => {
    renderDrawer();
    pressHeader("c");
    pointer("pointermove", 25);
    expect(sortLine()).not.toBeNull();
    expect(activeSidebarDrag()).toBe(SIDEBAR_DRAG_KIND.folderSort);

    pointer("pointerup", 25);
    expect(storedOrder()).toEqual(["p", "c", "a", "b"]);
    expect(shownOrder()).toEqual(["p", "c", "a", "b"]);
    expect(fakeFolderHost.calls).toEqual([`reorder ${WS} p,c,a,b`]);
    expect(sortLine()).toBeNull();
    expect(activeSidebarDrag()).toBeNull();

    // 松手后紧跟的 click 被吞掉，落点处的分组不会被当成点击展开。
    fireEvent.click(screen.getByText("组c"));
    expect(screen.getByRole("button", { name: /组c/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("置顶分组与普通分组各自成段：普通分组拖到置顶分组之上时夹在普通段首", () => {
    renderDrawer();
    pressHeader("b");
    pointer("pointermove", -40);
    pointer("pointerup", -40);
    expect(storedOrder()).toEqual(["p", "b", "a", "c"]);
  });

  it("按 Esc 取消：不写入", () => {
    renderDrawer();
    pressHeader("c");
    pointer("pointermove", 5);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(sortLine()).toBeNull();
    pointer("pointerup", 5);
    expect(storedOrder()).toEqual(["a", "p", "b", "c"]);
    expect(fakeFolderHost.calls).toEqual([]);
  });

  it("没过阈值就松手：当普通点击，切换展开、不写入", () => {
    renderDrawer();
    pressHeader("a");
    pointer("pointerup", 30);
    fireEvent.click(screen.getByText("组a"));
    expect(screen.getByRole("button", { name: /组a/ })).toHaveAttribute("aria-expanded", "true");
    expect(storedOrder()).toEqual(["a", "p", "b", "c"]);
  });

  it("对话拖拽在途时按下分组标题不进入排序", () => {
    renderDrawer();
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    pressHeader("c");
    pointer("pointermove", 25);
    pointer("pointerup", 25);
    release();
    expect(sortLine()).toBeNull();
    expect(storedOrder()).toEqual(["a", "p", "b", "c"]);
  });
});
