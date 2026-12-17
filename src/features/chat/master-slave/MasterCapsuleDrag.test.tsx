import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18next from "i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { WorkspaceTabBar, type WorkspaceTabItem } from "../../../shared/ui/WorkspaceTabBar";
import { TAB_MERGE_HOVER_MS } from "../../../shared/ui/tabDropGeometry";
import type { ThreadLinkGroup } from "./threadLinkApi";
import { useThreadLinkStore } from "./threadLinkStore";
import { useCapsuleStore } from "./capsuleStore";
import { useMasterSlaveTabs } from "./useMasterSlaveTabs";
import { MergeHintBar } from "./MergeHintBar";
import { SLAVE_MENU_OFFSET_PX } from "./constants";

/** 主从标签组的拖拽与 ▾ 下拉定位：标签组整体可拖、▾ 不触发拖拽、下拉对齐标签组。 */

const invokeCmd = vi.fn(hostReply);
vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: (cmd: string) => invokeCmd(cmd),
    invokeCommand: (cmd: string) => invokeCmd(cmd),
  };
});
vi.mock("../../../platform/listen", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/listen")>(
    "../../../platform/listen",
  );
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});

const TAB_WIDTH = 100;
const TAB_TOP = 0;
const TAB_HEIGHT = 32;
const FRAME_LEFT = 240;
const FRAME_WIDTH = 260;
const TRIGGER_LEFT = 460;
const TRIGGER_WIDTH = 28;
const VIEWPORT_WIDTH = 1024;
const VIEWPORT_HEIGHT = 768;
const MENU_WIDTH = 280;
const MENU_HEIGHT = 180;

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: "m",
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: ["s1", "s2"].map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

function hostReply(cmd: string): Promise<unknown> {
  return Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [linkGroup()] : undefined);
}

function Harness() {
  const tabIds = useChatStore((s) => s.openTabIds);
  const activeId = useChatStore((s) => s.activeThreadId);
  const tabItems: WorkspaceTabItem[] = tabIds.map((id) => ({
    id,
    title: `对话 ${id}`,
    active: id === activeId,
  }));
  const ms = useMasterSlaveTabs({
    groupId: DEFAULT_CHAT_GROUP_ID,
    tabIds,
    activeId,
    tabItems,
    reorderTab: useChatStore.getState().reorderTab,
    closeTabInGroup: useChatStore.getState().closeTabInGroup,
  });
  return (
    <>
      <WorkspaceTabBar
        tabs={ms.tabs}
        onSelect={vi.fn()}
        onClose={ms.onClose}
        onReorder={ms.onReorder}
        merge={ms.merge}
        tabRunWrapper={ms.tabRunWrapper}
        closeTitle="关闭"
      />
      <MergeHintBar hover={ms.mergeHover} masterId={ms.mergeMasterId} />
    </>
  );
}

function rect(left: number, width: number): DOMRect {
  return new DOMRect(left, TAB_TOP, width, TAB_HEIGHT);
}

/** jsdom 没有布局：标签按顺序每个 100px 宽，命中按横坐标落到对应标签。 */
function layoutTabs(container: HTMLElement) {
  const tabEls = Array.from(container.querySelectorAll<HTMLElement>("[data-workspace-tab-id]"));
  tabEls.forEach((el, i) => {
    el.getBoundingClientRect = () => rect(i * TAB_WIDTH, TAB_WIDTH);
    el.setPointerCapture = vi.fn();
    el.hasPointerCapture = vi.fn(() => false);
    el.releasePointerCapture = vi.fn();
  });
  document.elementFromPoint = (x: number) => tabEls[Math.floor(x / TAB_WIDTH)] ?? null;
  const byId = (id: string) => tabEls.find((el) => el.dataset.workspaceTabId === id)!;
  return { tabEls, byId };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    _loaded: true,
    threads: ["m", "s1", "s2", "x"].map((id) => ({
      id,
      title: `对话 ${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    openTabIds: ["x", "m", "s1"],
    activeThreadId: "s1",
    ...initialChatGroups(),
    streamingByThread: {},
    completedUnreadThreadIds: [],
    segmentsByThread: {},
    subagentTabs: {},
  });
  useThreadLinkStore.setState({ groups: { m: linkGroup() }, loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
  invokeCmd.mockImplementation(hostReply);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("主从标签组拖拽", () => {
  it("主标签挂着指针拖拽 handler，拖到普通标签中区停留后松手仍整体排序，不进入合并", () => {
    vi.useFakeTimers();
    const { container } = render(<Harness />);
    const { byId } = layoutTabs(container);
    const master = byId("m");
    fireEvent.pointerDown(master, { button: 0, clientX: 150, clientY: 10, pointerId: 1 });
    expect(master.setPointerCapture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(master, { clientX: 45, clientY: 10, pointerId: 1 });
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS * 2));
    expect(byId("x").dataset.mergeTarget).toBeUndefined();
    fireEvent.pointerUp(master, { clientX: 45, clientY: 10, pointerId: 1 });
    expect(useChatStore.getState().openTabIds).toEqual(["m", "x", "s1"]);
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(2);
  });

  it("普通标签拖到另一个标签中区停留后仍可设为主从", () => {
    vi.useFakeTimers();
    const link = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ groups: {}, link });
    invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [] : undefined),
    );
    useChatStore.setState({ openTabIds: ["x", "m"], activeThreadId: "x" });
    const { container } = render(<Harness />);
    const { byId } = layoutTabs(container);
    const source = byId("x");
    fireEvent.pointerDown(source, { button: 0, clientX: 50, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(source, { clientX: 150, clientY: 10, pointerId: 1 });
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS));
    expect(byId("m").dataset.mergeTarget).toBe("ok");
    fireEvent.pointerUp(source, { clientX: 150, clientY: 10, pointerId: 1 });
    expect(link).toHaveBeenCalledWith("x", "m");
  });

  it("跨项目标签合并：提示条用 hintCross，松手后调用 link", () => {
    vi.useFakeTimers();
    const link = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ groups: {}, link });
    invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? [] : undefined),
    );
    const inWorkspace = (id: string, workspaceUuid: string) => ({
      id,
      title: `对话 ${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid,
    });
    useChatStore.setState({
      threads: [inWorkspace("x", "ws-a"), inWorkspace("m", "ws-b")],
      openTabIds: ["x", "m"],
      activeThreadId: "x",
    });
    const { container } = render(<Harness />);
    const { byId } = layoutTabs(container);
    const source = byId("x");
    fireEvent.pointerDown(source, { button: 0, clientX: 50, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(source, { clientX: 150, clientY: 10, pointerId: 1 });
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS));
    expect(screen.getByTestId("merge-hint-bar")).toHaveTextContent(
      i18next.t("chat:masterSlave.merge.hintCross", { master: "对话 m" }),
    );
    fireEvent.pointerUp(source, { clientX: 150, clientY: 10, pointerId: 1 });
    expect(link).toHaveBeenCalledWith("x", "m");
  });

  it("在 ▾ 上按下拖动不会启动标签拖拽，也不改变标签顺序", () => {
    const { container } = render(<Harness />);
    const { tabEls } = layoutTabs(container);
    const trigger = screen.getByTestId("capsule-slave-menu");
    fireEvent.pointerDown(trigger, { button: 0, clientX: 300, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(trigger, { clientX: 20, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(trigger, { clientX: 20, clientY: 10, pointerId: 1 });
    for (const el of tabEls) expect(el.setPointerCapture).not.toHaveBeenCalled();
    expect(useChatStore.getState().openTabIds).toEqual(["x", "m", "s1"]);
  });

  it("点击 ▾ 只打开下拉，不触发拖拽；拖完主标签也不会误开下拉", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    const { tabEls, byId } = layoutTabs(container);
    const master = byId("m");
    fireEvent.pointerDown(master, { button: 0, clientX: 150, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(master, { clientX: 20, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(master, { clientX: 20, clientY: 10, pointerId: 1 });
    expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument();
    const order = useChatStore.getState().openTabIds;

    tabEls.forEach((el) => vi.mocked(el.setPointerCapture).mockClear());
    await user.click(screen.getByTestId("capsule-slave-menu"));
    expect(await screen.findByTestId("slave-menu")).toBeInTheDocument();
    for (const el of tabEls) expect(el.setPointerCapture).not.toHaveBeenCalled();
    expect(useChatStore.getState().openTabIds).toEqual(order);
  });
});

describe("▾ 下拉定位", () => {
  it("以整个标签组为基准：菜单左边缘对齐标签组左边缘，而不是 ▾ 按钮", async () => {
    const user = userEvent.setup();
    // jsdom 没有布局：其余元素（含标签滚动容器这类裁剪祖先）都给一块视口大小的框，
    // 不然 shift 会把菜单夹进 0 宽的边界。
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === "slave-menu"
        ? new DOMRect(0, 0, MENU_WIDTH, MENU_HEIGHT)
        : new DOMRect(0, 0, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
    });
    // Floating UI 用 documentElement 的 clientWidth / clientHeight 当视口，jsdom 里是 0。
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(VIEWPORT_WIDTH);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(VIEWPORT_HEIGHT);
    render(<Harness />);
    const capsule = screen.getByTestId("master-capsule");
    capsule.getBoundingClientRect = () => rect(FRAME_LEFT, FRAME_WIDTH);
    const trigger = within(capsule).getByTestId("capsule-slave-menu");
    trigger.getBoundingClientRect = () => rect(TRIGGER_LEFT, TRIGGER_WIDTH);
    await user.click(trigger);
    const menu = await screen.findByTestId("slave-menu");
    await waitFor(() => expect(menu.style.left).toBe(`${FRAME_LEFT}px`));
    expect(menu.style.top).toBe(`${TAB_TOP + TAB_HEIGHT + SLAVE_MENU_OFFSET_PX}px`);
    expect(menu).toHaveAttribute("data-overlay-placement", "bottom-start");
  });
});
