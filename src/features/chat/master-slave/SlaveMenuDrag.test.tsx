import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { registerChatDropTarget } from "../../../platform/localFileDrag";
import type { ContextReference } from "../../../entities/chat";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { useThreadLinkStore } from "./threadLinkStore";
import { useCapsuleStore } from "./capsuleStore";
import { TabsHarness } from "./slaveMenuTestHarness";
import {
  COMPOSER_TOP,
  PANE_Y,
  TAB_WIDTH,
  externalDrop,
  layoutTabs,
  linkGroup,
  pointerTo,
} from "./slaveMenuTestLayout";

/** 下拉行拖出：与标签同一个拖拽会话，落在标签栏 / 组框 / 输入框 / 对话区；固定展开后拖动不收起。 */

const invokeCmd = vi.fn(hostReply);
vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: (cmd: string, args?: unknown) => invokeCmd(cmd, args),
    invokeCommand: (cmd: string, args?: unknown) => invokeCmd(cmd, args),
  };
});
vi.mock("../../../platform/listen", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/listen")>(
    "../../../platform/listen",
  );
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});

function hostReply(cmd: string, args?: unknown): Promise<unknown> {
  if (cmd === CMD.THREAD_LINK_LIST) return Promise.resolve([linkGroup()]);
  if (cmd === CMD.THREAD_LINK_REORDER) {
    const ids = (args as { slaveThreadIds: string[] }).slaveThreadIds;
    const group = linkGroup();
    return Promise.resolve({
      ...group,
      slaves: ids.map((id, i) => ({ ...group.slaves[0], thread_id: id, sort_order: i })),
    });
  }
  return Promise.resolve(undefined);
}

const ROW_Y = 100;
/** 越过 6px 拖拽阈值、仍停在对话区的第一步移动。 */
const DRAG_START_Y = ROW_Y + TAB_WIDTH / 10;
const chatDrop = {
  setActive: vi.fn(),
  onDrop: vi.fn(),
  onDropReferences: vi.fn((_refs: ContextReference[]) => undefined),
};
let unregisterChat: () => void = () => undefined;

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
    activeThreadId: "x",
    ...initialChatGroups(),
    streamingByThread: {},
    completedUnreadThreadIds: [],
    segmentsByThread: {},
    subagentTabs: {},
  });
  useThreadLinkStore.setState({ groups: { m: linkGroup() }, loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
  invokeCmd.mockClear();
  invokeCmd.mockImplementation(hostReply);
  externalDrop.mockClear();
  chatDrop.setActive.mockClear();
  chatDrop.onDropReferences.mockClear();
  unregisterChat = registerChatDropTarget(chatDrop);
});

afterEach(() => {
  unregisterChat();
  vi.restoreAllMocks();
});

async function openMenu() {
  await userEvent.setup().click(screen.getByTestId("capsule-slave-menu"));
  return screen.findByTestId("slave-menu");
}

function row(id: string): HTMLElement {
  return screen.getAllByTestId("slave-menu-item").find((el) => el.dataset.slaveId === id)!;
}

/** 在下拉行上按下并拖过阈值。 */
function startRowDrag(id: string) {
  fireEvent.pointerDown(row(id), { button: 0, clientX: 10, clientY: ROW_Y, pointerId: 1 });
  act(() => pointerTo(10, DRAG_START_Y, "pointerMove"));
}

function dropAt(x: number, y: number) {
  act(() => pointerTo(x, y, "pointerMove"));
  act(() => pointerTo(x, y, "pointerUp"));
}

const commands = () => invokeCmd.mock.calls.map((call) => call[0]);

describe("下拉行拖到标签栏", () => {
  it("落在组外的标签前：打开该协作对话，并按标签拖出组的行为解除后排到插入线处", async () => {
    const { container } = render(<TabsHarness />);
    const { order } = layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    dropAt(TAB_WIDTH / 10, TAB_WIDTH / 10);
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    expect(useChatStore.getState().openTabIds[0]).toBe("s2");
    expect(commands()).toContain(CMD.THREAD_LINK_REMOVE);
    await waitFor(() => expect(order()[0]).toBe("s2"));
  });

  it("落在组框内（主标签之后）：成为组内标签，并按落点调整组内顺序", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    dropAt(TAB_WIDTH * 2 - TAB_WIDTH / 10, TAB_WIDTH / 10);
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    expect(useChatStore.getState().openTabIds).toContain("s2");
    expect(commands()).not.toContain(CMD.THREAD_LINK_REMOVE);
    const reorder = invokeCmd.mock.calls.find((call) => call[0] === CMD.THREAD_LINK_REORDER);
    expect(reorder?.[1]).toMatchObject({ slaveThreadIds: ["s2", "s1"] });
    await waitFor(() =>
      expect(within(screen.getByTestId("master-capsule")).getByText("对话 s2")).toBeInTheDocument(),
    );
  });
});

describe("下拉行拖到本栏、而该对话已开在另一栏（F18）", () => {
  it("按「移动」处理：本栏在插入线处出现并激活，另一栏不再有它", async () => {
    useChatStore.setState({
      chatGroups: [
        { id: DEFAULT_CHAT_GROUP_ID, tabIds: [], activeId: null },
        { id: "right", tabIds: ["s2", "y"], activeId: "s2" },
      ],
    });
    const { container } = render(<TabsHarness />);
    const { order } = layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    dropAt(TAB_WIDTH / 10, TAB_WIDTH / 10);
    const s = useChatStore.getState();
    expect(s.focusedChatGroupId).toBe(DEFAULT_CHAT_GROUP_ID);
    expect(s.activeThreadId).toBe("s2");
    expect(s.openTabIds[0]).toBe("s2");
    expect(s.chatGroups.find((g) => g.id === "right")).toMatchObject({
      tabIds: ["y"],
      activeId: "y",
    });
    await waitFor(() => expect(order()[0]).toBe("s2"));
  });
});

describe("下拉行拖到对话区", () => {
  it("落在对话区：与标签走同一个 onExternalDrop，未消费时在本窗格打开", async () => {
    const { container } = render(<TabsHarness />);
    const { byId } = layoutTabs(container);
    const tab = byId("x");
    fireEvent.pointerDown(tab, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(tab, { clientX: 10, clientY: PANE_Y, pointerId: 1 });
    fireEvent.pointerUp(tab, { clientX: 10, clientY: PANE_Y, pointerId: 1 });
    expect(externalDrop).toHaveBeenLastCalledWith("x", 10, PANE_Y);

    await openMenu();
    startRowDrag("s2");
    dropAt(10, PANE_Y);
    expect(externalDrop).toHaveBeenLastCalledWith("s2", 10, PANE_Y);
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    expect(chatDrop.onDropReferences).not.toHaveBeenCalled();
  });

  it("落在输入框：拖动中输入框高亮，松手插入该协作对话的引用，不打开标签", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    act(() => pointerTo(10, COMPOSER_TOP + 1, "pointerMove"));
    expect(chatDrop.setActive).toHaveBeenLastCalledWith(true);
    act(() => pointerTo(10, COMPOSER_TOP + 1, "pointerUp"));
    expect(externalDrop).toHaveBeenLastCalledWith("s2", 10, COMPOSER_TOP + 1);
    expect(chatDrop.onDropReferences).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "conversation", target: "s2", title: "对话 s2" }),
    ]);
    expect(useChatStore.getState().openTabIds).not.toContain("s2");
    expect(chatDrop.setActive).toHaveBeenLastCalledWith(false);
  });
});

describe("下拉行拖动的开始、取消与点击", () => {
  it("未固定展开：一开始拖就收起下拉，拖完也不再打开", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    expect(screen.getByTestId("capsule-slave-menu")).toHaveAttribute("aria-expanded", "false");
    dropAt(10, PANE_Y);
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());
  });

  it("Esc 取消拖拽：不打开、不插入，松手也不再落下", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    await openMenu();
    startRowDrag("s2");
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => pointerTo(10, PANE_Y, "pointerUp"));
    expect(externalDrop).not.toHaveBeenCalled();
    expect(useChatStore.getState().openTabIds).not.toContain("s2");
    expect(useChatStore.getState().activeThreadId).toBe("x");
  });

  it("单击行照常打开该协作对话并关闭下拉", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    await openMenu();
    await userEvent.setup().click(row("s2"));
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());
  });
});

describe("固定展开时拖动", () => {
  beforeEach(() => {
    useCapsuleStore.setState({ records: { m: { expanded: true } } });
  });

  it("拖出一行时下拉不关：拖动中半透明且不接指针，松手恢复，可接着拖下一条；Esc 才关闭", async () => {
    const { container } = render(<TabsHarness />);
    layoutTabs(container);
    const menu = await openMenu();
    startRowDrag("s2");
    expect(menu).toHaveAttribute("data-dragging", "true");
    expect(menu).toHaveClass("pointer-events-none", "opacity-40");
    dropAt(10, PANE_Y);
    expect(useChatStore.getState().activeThreadId).toBe("s2");
    expect(screen.getByTestId("slave-menu")).not.toHaveAttribute("data-dragging");
    expect(screen.getByTestId("slave-menu")).not.toHaveClass("pointer-events-none");

    startRowDrag("s1");
    dropAt(10, PANE_Y);
    expect(useChatStore.getState().activeThreadId).toBe("s1");
    expect(screen.getByTestId("slave-menu")).toBeInTheDocument();

    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("slave-menu")).not.toBeInTheDocument());
  });

  it("整组重排、组内重排、从下拉拖出一行之后仍保持展开", async () => {
    useChatStore.setState({ openTabIds: ["x", "m", "s1"] });
    const { container } = render(<TabsHarness />);
    const { byId } = layoutTabs(container);
    const expanded = () => useCapsuleStore.getState().records.m?.expanded;
    const capsuleExpanded = () => screen.getByTestId("master-capsule").dataset.expanded;

    const master = byId("m");
    fireEvent.pointerDown(master, { button: 0, clientX: 150, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(master, { clientX: 5, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(master, { clientX: 5, clientY: 10, pointerId: 1 });
    expect(useChatStore.getState().openTabIds).toEqual(["m", "x", "s1"]);
    expect(expanded()).toBe(true);
    expect(capsuleExpanded()).toBe("true");

    await openMenu();
    startRowDrag("s2");
    dropAt(10, PANE_Y);
    expect(expanded()).toBe(true);
    await waitFor(() => expect(byId("s2")).toBeDefined());

    const { byId: byIdNow } = layoutTabs(container);
    const inner = byIdNow("s2");
    const s1Left = Array.from(container.querySelectorAll("[data-workspace-tab-id]")).findIndex(
      (el) => (el as HTMLElement).dataset.workspaceTabId === "s1",
    );
    const beforeS1 = s1Left * TAB_WIDTH + TAB_WIDTH / 10;
    fireEvent.pointerDown(inner, { button: 0, clientX: 350, clientY: 10, pointerId: 2 });
    fireEvent.pointerMove(inner, { clientX: beforeS1, clientY: 10, pointerId: 2 });
    fireEvent.pointerUp(inner, { clientX: beforeS1, clientY: 10, pointerId: 2 });
    expect(commands()).toContain(CMD.THREAD_LINK_REORDER);
    expect(commands()).not.toContain(CMD.THREAD_LINK_REMOVE);
    expect(expanded()).toBe(true);
    expect(capsuleExpanded()).toBe("true");
  });
});
