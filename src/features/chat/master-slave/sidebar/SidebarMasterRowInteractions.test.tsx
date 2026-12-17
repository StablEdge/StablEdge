/**
 * 左栏主从行的交互回归：展开钮可点、状态点在对话行框内、主 / 从对话行能拖进输入框与分组。
 * 拖拽走真实的 contextReferenceDrag + localFileDrag（只替换 elementFromPoint 命中），
 * 覆盖「主从行拖不进输入框」整条链路。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18next from "i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { SidebarThreadList } from "../../../../components/Layout/workspaceSidebar/SidebarThreadList";
import {
  DRAG_THRESHOLD_PX,
  LOCAL_FILE_DROPZONE_ATTR,
  registerChatDropTarget,
} from "../../../../platform/localFileDrag";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { indexGroups } from "../threadLinkModel";
import { groupThreadsByLink } from "./groupThreadsByLink";
import { SidebarLinkContext, type SidebarLinkContextValue } from "./sidebarLinkContext";
import { MasterSlaveGroupRow } from "./MasterSlaveGroupRow";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";
import { useQuestionStore } from "../question/questionStore";
import { useSidebarFolderStore } from "../../sidebarFolders/sidebarFolderStore";
import { folderDropZoneProps } from "../../sidebarFolders/sidebarDropTarget";
import {
  DEFAULT_SIDEBAR_FOLDER_COLOR as COLOR,
  DEFAULT_SIDEBAR_FOLDER_ICON as ICON,
} from "../../sidebarFolders/sidebarFolderAppearance";

vi.mock("../../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../../platform/invoke")>(
    "../../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: vi.fn(() => Promise.resolve([])),
    invokeCommand: vi.fn(() => Promise.resolve([])),
  };
});
vi.mock("../../../../api/sidebarFolders", () => ({ moveThreadToFolder: async () => {} }));

const START = 10;
const PAST_THRESHOLD = START + DRAG_THRESHOLD_PX * 4;

/** 跨项目组行的名字取自文案键，改名时不跟着改测试。 */
const crossGroupName = (masterTitle: string) =>
  i18next.t("chat:masterSlave.sidebar.groupName", { master: masterTitle });

function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return { id, title: `对话${id}`, createdAt: 0, updatedAt: 1, workspaceUuid: "ws-a", ...extra };
}

function group(master: string, slaves: string[], cross = false): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: "ws-a",
    cross_workspace: cross,
    slaves: slaves.map((id, index) => ({
      thread_id: id,
      workspace_uuid: cross ? "ws-b" : "ws-a",
      sort_order: index,
      created_at_ms: 0,
      cross_workspace: cross,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

const rowProps = {
  activeThreadId: null,
  onSwitch: vi.fn(),
  onDelete: vi.fn(),
  onRename: vi.fn(),
  onTogglePin: vi.fn(),
};

function contextFor(threads: Thread[], list: ThreadLinkGroup[]): SidebarLinkContextValue {
  const groups = indexGroups(list);
  return {
    groups,
    activity: groupThreadsByLink(threads, groups).activity,
    projectName: (uuid) => uuid ?? undefined,
  };
}

function renderList(
  threads: Thread[],
  list: ThreadLinkGroup[],
  extra: Partial<Parameters<typeof SidebarThreadList>[0]> = {},
) {
  useChatStore.setState({ threads });
  const ctx = contextFor(threads, list);
  return render(
    <SidebarLinkContext.Provider value={ctx}>
      <SidebarThreadList
        threads={groupThreadsByLink(threads, ctx.groups).visibleThreads}
        rowProps={rowProps}
        emptyText="空"
        {...extra}
      />
    </SidebarLinkContext.Provider>,
  );
}

function titleButton(threadId: string): HTMLElement {
  const item = document.querySelector(
    `[data-testid='sidebar-thread-item'][data-thread-id='${threadId}']`,
  );
  const button = item?.querySelector("button");
  if (!(button instanceof HTMLElement)) throw new Error(`no title button for ${threadId}`);
  return button;
}

const pointer = (type: string, x: number, y: number) =>
  window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));

function dragFrom(element: HTMLElement) {
  fireEvent.pointerDown(element, { button: 0, clientX: START, clientY: START });
  pointer("pointermove", PAST_THRESHOLD, PAST_THRESHOLD);
  pointer("pointerup", PAST_THRESHOLD, PAST_THRESHOLD);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

const originalElementFromPoint = document.elementFromPoint;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  useSidebarMasterExpandStore.setState({ records: {} });
  useQuestionStore.setState({ byMaster: {} });
});

afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
  document.elementFromPoint = originalElementFromPoint;
});

describe("左栏主对话行展开", () => {
  it("点网络图标展开后能看到从对话行，再点收起", async () => {
    renderList([thread("m"), thread("s")], [group("m", ["s"])]);
    expect(screen.queryByTestId("sidebar-slave-row")).toBeNull();
    const toggle = screen.getByTestId("sidebar-master-toggle");
    await userEvent.click(toggle);
    const slaveRow = screen.getByTestId("sidebar-slave-row");
    expect(within(slaveRow).getByText("对话s")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("展开钮叠在对话行之上（z-10），按下不会开始拖拽对话", () => {
    renderList([thread("m"), thread("s")], [group("m", ["s"])]);
    const toggle = screen.getByTestId("sidebar-master-toggle");
    expect(toggle).toHaveClass("absolute", "z-10");
    const onDrop = vi.fn();
    const zone = document.createElement("div");
    zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
    cleanups.push(registerChatDropTarget({ onDrop, onDropReferences: onDrop, setActive: vi.fn() }));
    document.elementFromPoint = vi.fn(() => zone);
    dragFrom(toggle);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("跨项目主从组：先展开组、再展开主对话，两层都能点开", async () => {
    const threads = [thread("m"), thread("s", { workspaceUuid: "ws-b" })];
    useChatStore.setState({ threads });
    const ctx = contextFor(threads, [group("m", ["s"], true)]);
    const link = groupThreadsByLink(threads, ctx.groups).crossGroups[0];
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <MasterSlaveGroupRow link={link} rowProps={rowProps} />
      </SidebarLinkContext.Provider>,
    );
    await userEvent.click(
      screen.getByRole("button", { name: (name) => name.startsWith(crossGroupName("对话m")) }),
    );
    await userEvent.click(screen.getByTestId("sidebar-master-toggle"));
    expect(within(screen.getByTestId("sidebar-slave-row")).getByText("对话s")).toBeInTheDocument();
    expect(useSidebarMasterExpandStore.getState().records.m).toEqual({ group: true, master: true });
  });
});

describe("左栏主对话收起时的状态点", () => {
  it("状态点画在主对话行（hover 框）里，而不是行外", () => {
    renderList([thread("m"), thread("s1"), thread("s2")], [group("m", ["s1", "s2"])]);
    const row = screen.getByTestId("sidebar-master-row");
    const dots = within(row).getByTestId("link-status-dots");
    const item = dots.closest("[data-testid='sidebar-thread-item']");
    expect(item).toHaveAttribute("data-thread-id", "m");
    expect(dots.closest("[data-testid='sidebar-thread-trailing-slot']")).not.toBeNull();
    expect(dots.querySelectorAll("[data-tone]")).toHaveLength(2);
  });

  it("展开后不再画汇总状态点", () => {
    useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
    renderList([thread("m"), thread("s")], [group("m", ["s"])]);
    const row = screen.getByTestId("sidebar-master-row");
    expect(within(row).queryByTestId("link-status-dots")).toBeNull();
    expect(within(row).queryByTestId("sidebar-thread-trailing-slot")).toBeNull();
  });
});

describe("左栏主从行拖拽", () => {
  function registerComposer() {
    const zone = document.createElement("div");
    zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
    const onDropReferences = vi.fn();
    cleanups.push(
      registerChatDropTarget({ onDrop: vi.fn(), onDropReferences, setActive: vi.fn() }),
    );
    document.elementFromPoint = vi.fn(() => zone);
    return onDropReferences;
  }

  it("主对话行、从对话行拖进输入框都投递为对话引用", () => {
    useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
    renderList([thread("m"), thread("s")], [group("m", ["s"])]);
    const onDropReferences = registerComposer();
    expect(titleButton("m")).toHaveAttribute("draggable", "false");

    dragFrom(titleButton("m"));
    expect(onDropReferences).toHaveBeenLastCalledWith([
      expect.objectContaining({ kind: "conversation", target: "m", title: "对话m" }),
    ]);

    dragFrom(titleButton("s"));
    expect(onDropReferences).toHaveBeenCalledTimes(2);
    expect(onDropReferences).toHaveBeenLastCalledWith([
      expect.objectContaining({ kind: "conversation", target: "s", title: "对话s" }),
    ]);
  });

  it("主、从对话行与普通行一样拿到侧栏落点与「移动到分组」", () => {
    useSidebarMasterExpandStore.setState({ records: { m: { master: true } } });
    const drop = vi.fn();
    const element = document.createElement("div");
    const resolveDropTarget = vi.fn(() => ({ element, drop }));
    renderList([thread("m"), thread("s")], [group("m", ["s"])], {
      resolveDropTarget,
      moveTargets: [{ id: "f1", name: "分组一" }],
      onMoveThread: vi.fn(),
    });
    document.elementFromPoint = vi.fn(() => null);

    dragFrom(titleButton("m"));
    expect(resolveDropTarget).toHaveBeenCalledWith("m", PAST_THRESHOLD, PAST_THRESHOLD);
    dragFrom(titleButton("s"));
    expect(resolveDropTarget).toHaveBeenCalledWith("s", PAST_THRESHOLD, PAST_THRESHOLD);
    expect(drop).toHaveBeenCalledTimes(2);

    fireEvent.contextMenu(titleButton("s"), { clientX: 1, clientY: 1 });
    expect(screen.getByRole("menuitem", { name: /分组一/ })).toBeInTheDocument();
  });

  it("跨项目组里主、从对话行拖进各自项目的分组都能投递", () => {
    useSidebarFolderStore.setState({
      foldersByWorkspace: {
        "ws-a": [{ id: "fa", name: "分组A", icon: ICON, color: COLOR, pinned: false }],
        "ws-b": [{ id: "fb", name: "分组B", icon: ICON, color: COLOR, pinned: false }],
      },
      folderIdByThread: {},
    });
    useSidebarMasterExpandStore.setState({ records: { m: { group: true, master: true } } });
    const threads = [thread("m"), thread("s", { workspaceUuid: "ws-b" })];
    useChatStore.setState({ threads });
    const ctx = contextFor(threads, [group("m", ["s"], true)]);
    const link = groupThreadsByLink(threads, ctx.groups).crossGroups[0];
    render(
      <SidebarLinkContext.Provider value={ctx}>
        <MasterSlaveGroupRow link={link} rowProps={rowProps} />
      </SidebarLinkContext.Provider>,
    );
    const zoneA = document.createElement("div");
    const zoneB = document.createElement("div");
    for (const [zone, ws, folder] of [
      [zoneA, "ws-a", "fa"],
      [zoneB, "ws-b", "fb"],
    ] as const) {
      for (const [key, value] of Object.entries(folderDropZoneProps(ws, folder))) {
        zone.setAttribute(key, value);
      }
      document.body.appendChild(zone);
      cleanups.push(() => zone.remove());
    }

    // 拖到别的项目的分组：不可放。
    document.elementFromPoint = vi.fn(() => zoneB);
    dragFrom(titleButton("m"));
    expect(useSidebarFolderStore.getState().folderIdByThread.m).toBeUndefined();

    dragFrom(titleButton("s"));
    expect(useSidebarFolderStore.getState().folderIdByThread.s).toBe("fb");
    document.elementFromPoint = vi.fn(() => zoneA);
    dragFrom(titleButton("m"));
    expect(useSidebarFolderStore.getState().folderIdByThread.m).toBe("fa");

    fireEvent.contextMenu(titleButton("s"), { clientX: 1, clientY: 1 });
    expect(screen.getByRole("menuitem", { name: /移出分组/ })).toBeInTheDocument();
  });
});
