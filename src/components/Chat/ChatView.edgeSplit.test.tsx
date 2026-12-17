// @vitest-environment jsdom
/**
 * 对话标签拖到某栏四边新开一栏（用户 Q-41 新增范围）：真实 chatStore + 真实标签栏拖动 + 真实
 * 布局树，ChatThreadView 换成带挂载计数的桩。覆盖四边各开一栏（位置、方向、chatGroups 顺序）、
 * 落点高亮、新栏里的对话不重挂（含被包进上下分栏而重挂的那一栏）、主对话整组随行、本栏只剩它时
 * 不分、达上限不分、多栏 / 上下分栏布局下拖空关栏。
 */
import { render } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const host = vi.hoisted(() => ({ calls: [] as string[], links: [] as unknown[] }));
vi.mock("../../platform/invoke", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/invoke")>("../../platform/invoke");
  const reply = (cmd: string) => {
    host.calls.push(cmd);
    return Promise.resolve(cmd === CMD.THREAD_LINK_LIST ? host.links : undefined);
  };
  return { ...actual, invokeCmd: reply, invokeCommand: reply };
});
vi.mock("../../platform/listen", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/listen")>("../../platform/listen");
  return { ...actual, listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)) };
});
vi.mock("@ant-design/x-markdown/es/XMarkdown/index.css", () => ({}));
vi.mock("../../features/media/viewer/MediaViewer", () => ({ MediaViewer: () => null }));
vi.mock("./ChatResourceContextMenu", () => ({ ChatResourceContextMenu: () => null }));
vi.mock("./ChatSelectionToolbar", () => ({ ChatSelectionToolbar: () => null }));
vi.mock("../../features/chat/ChatThreadView", async () => ({
  ChatThreadView: (await import("./ChatThreadViewProbe")).ChatThreadViewProbe,
}));

import { useChatStore } from "../../stores/chatStore";
import { WORKSPACE_DROP_EDGE, type WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import { useThreadLinkStore } from "../../features/chat/master-slave/threadLinkStore";
import { useCapsuleStore } from "../../features/chat/master-slave/capsuleStore";
import { linkGroup } from "../../features/chat/master-slave/slaveMenuTestLayout";
import { useChatSplitLayoutStore } from "../../features/chat/split-layout/chatSplitLayoutStore";
import { ChatView } from "./ChatView";
import {
  PANE_HEIGHT,
  PANE_WIDTH,
  TAB_HEIGHT,
  TAB_PART,
  dragTabTo,
  endTabDrag,
  layoutPanes,
  startTabDrag,
  tabX,
} from "./chatPaneDragTestLayout";
import { paneState, seedChatPanes } from "./chatPaneTestSeed";
import { resetThreadViewCounts, threadViewCounts as views } from "./chatThreadViewProbeCounts";

const LEFT = "left";
const MIDDLE = "middle";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d", "e", "m", "s1", "s2"];
const BAR_Y = TAB_HEIGHT / 2;
const COLUMN_SELECTOR = '[data-chat-split="column"]';
/** 落在某栏某条边感应带内的相对位置（fx, fy）。 */
const EDGE_POINT: Record<Exclude<WorkspaceDropEdge, "center">, [number, number]> = {
  [WORKSPACE_DROP_EDGE.LEFT]: [0.05, 0.5],
  [WORKSPACE_DROP_EDGE.RIGHT]: [0.95, 0.5],
  [WORKSPACE_DROP_EDGE.TOP]: [0.5, 0.1],
  [WORKSPACE_DROP_EDGE.BOTTOM]: [0.5, 0.9],
};

function edgePoint(paneIndex: number, edge: keyof typeof EDGE_POINT): [number, number] {
  const [fx, fy] = EDGE_POINT[edge];
  return [(paneIndex + fx) * PANE_WIDTH, fy * PANE_HEIGHT];
}

function groupIds() {
  return useChatStore.getState().chatGroups.map((g) => g.id);
}

function paneIds(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-chat-group]")].map(
    (el) => el.dataset.chatGroup,
  );
}

function newGroupId() {
  const id = groupIds().find((g) => ![LEFT, MIDDLE, RIGHT].includes(g));
  if (!id) throw new Error("no new group");
  return id;
}

function renderTwoPanes() {
  seedChatPanes(
    [
      { id: LEFT, tabIds: ["a", "b"], activeId: "a" },
      { id: RIGHT, tabIds: ["c", "d"], activeId: "c" },
    ],
    IDS,
  );
  const view = render(<ChatView />);
  return { ...view, layout: layoutPanes(view.container) };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  host.calls = [];
  host.links = [];
  resetThreadViewCounts();
  useThreadLinkStore.setState({ groups: {}, loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
  useChatSplitLayoutStore.setState({ tree: null, dropTarget: null });
});

describe("拖到栏边新开一栏", () => {
  it.each([
    [WORKSPACE_DROP_EDGE.LEFT, ["left", "new", "right"], null],
    [WORKSPACE_DROP_EDGE.RIGHT, ["left", "right", "new"], null],
    [WORKSPACE_DROP_EDGE.TOP, ["left", "new", "right"], ["new", "right"]],
    [WORKSPACE_DROP_EDGE.BOTTOM, ["left", "right", "new"], ["right", "new"]],
  ] as const)("拖到右栏 %s 边：新栏位置、上下分栏与 chatGroups 顺序", (edge, order, column) => {
    const { container, layout } = renderTwoPanes();
    const [x, y] = edgePoint(1, edge);
    const tab = layout.tab(LEFT, "a");
    startTabDrag(tab, x, y);
    const overlay = container.querySelector<HTMLElement>(
      `[data-chat-group="${RIGHT}"] [data-pane-drop-edge]`,
    );
    expect(overlay?.dataset.paneDropEdge).toBe(edge);
    endTabDrag(tab, x, y);

    const created = newGroupId();
    const named = (id: string) => (id === "new" ? created : id);
    expect(groupIds()).toEqual(order.map(named));
    expect(paneIds(container)).toEqual(order.map(named));
    expect(paneState(created)).toEqual({ tabIds: ["a"], activeId: "a" });
    expect(useChatStore.getState().focusedChatGroupId).toBe(created);
    expect(paneState(LEFT)).toEqual({ tabIds: ["b"], activeId: "b" });
    const columnEl = container.querySelector(COLUMN_SELECTOR);
    if (column) {
      expect(paneIds(columnEl as HTMLElement)).toEqual(column.map(named));
    } else {
      expect(columnEl).toBeNull();
    }
    expect(container.querySelector("[data-pane-drop-edge]")).toBeNull();
    // 新栏里的 a 与被包进上下分栏的右栏里的 c 都只挂载过一次。
    expect(views.mounts.a).toBe(1);
    expect(views.unmounts.a).toBeUndefined();
    expect(views.mounts.c).toBe(1);
    expect(views.unmounts.c).toBeUndefined();
    const viewA = container.querySelector<HTMLElement>('[data-thread="a"]');
    expect(viewA?.closest<HTMLElement>("[data-chat-group]")?.dataset.chatGroup).toBe(created);
    expect(viewA?.dataset.owner).toBe(created);
  });

  it("拖主对话到栏边：开着的从对话随行到新栏，关系不变、新栏组成胶囊", () => {
    host.links = [linkGroup()];
    useThreadLinkStore.setState({ groups: { m: linkGroup() } });
    useCapsuleStore.setState({ records: { m: { expanded: true } } });
    seedChatPanes(
      [
        { id: LEFT, tabIds: ["a", "m", "s1", "s2"], activeId: "m" },
        { id: RIGHT, tabIds: ["c"], activeId: "c" },
      ],
      IDS,
    );
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    const [x, y] = edgePoint(1, WORKSPACE_DROP_EDGE.BOTTOM);
    dragTabTo(layout.tab(LEFT, "m"), x, y);
    const created = newGroupId();
    expect(paneState(created)).toEqual({ tabIds: ["m", "s1", "s2"], activeId: "m" });
    expect(paneState(LEFT).tabIds).toEqual(["a"]);
    expect(host.calls).not.toContain(CMD.THREAD_LINK_REMOVE);
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(2);
    const pane = container.querySelector(`[data-chat-group="${created}"]`);
    expect(pane?.querySelector('[data-testid="master-capsule"]')).not.toBeNull();
    expect(views.mounts.m).toBe(1);
  });

  it("本栏只剩它（连同随行从对话）时拖到本栏边上不分；还有别的标签时可以分", () => {
    seedChatPanes(
      [
        { id: LEFT, tabIds: ["a"], activeId: "a" },
        { id: RIGHT, tabIds: ["c", "d"], activeId: "c" },
      ],
      IDS,
    );
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), ...edgePoint(0, WORKSPACE_DROP_EDGE.RIGHT));
    expect(groupIds()).toEqual([LEFT, RIGHT]);
    dragTabTo(layout.tab(RIGHT, "c"), ...edgePoint(1, WORKSPACE_DROP_EDGE.BOTTOM));
    const created = newGroupId();
    expect(groupIds()).toEqual([LEFT, RIGHT, created]);
    expect(paneIds(container.querySelector(COLUMN_SELECTOR) as HTMLElement)).toEqual([
      RIGHT,
      created,
    ]);
  });

  it("已达三栏上限时拖到栏边不分屏、不移动", () => {
    seedChatPanes(
      [
        { id: LEFT, tabIds: ["a", "b"], activeId: "a" },
        { id: MIDDLE, tabIds: ["c"], activeId: "c" },
        { id: RIGHT, tabIds: ["d"], activeId: "d" },
      ],
      IDS,
    );
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), ...edgePoint(1, WORKSPACE_DROP_EDGE.TOP));
    expect(groupIds()).toEqual([LEFT, MIDDLE, RIGHT]);
    expect(paneState(LEFT).tabIds).toEqual(["a", "b"]);
  });
});

describe("多栏布局下拖空关栏", () => {
  it("三栏横排：中栏唯一的标签拖到右栏，中栏关闭，剩下两栏分隔线正确", () => {
    seedChatPanes(
      [
        { id: LEFT, tabIds: ["a", "b"], activeId: "a" },
        { id: MIDDLE, tabIds: ["c"], activeId: "c" },
        { id: RIGHT, tabIds: ["d", "e"], activeId: "d" },
      ],
      IDS,
    );
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(MIDDLE, "c"), tabX(2, 1, TAB_PART.BEFORE), BAR_Y);
    expect(groupIds()).toEqual([LEFT, RIGHT]);
    expect(paneState(RIGHT)).toEqual({ tabIds: ["d", "c", "e"], activeId: "c" });
    const panes = layout.panes();
    expect(panes.map((el) => el.dataset.chatGroup)).toEqual([LEFT, RIGHT]);
    expect(panes[0]).not.toHaveClass("border-l");
    expect(panes[1]).toHaveClass("border-l");
    expect(views.mounts.c).toBe(1);
    expect(views.unmounts.c).toBeUndefined();
  });

  it("上下分栏：上栏唯一的标签拖回左栏，上栏关闭，下栏收回整列、不再有上下分栏", () => {
    const { container, layout } = renderTwoPanes();
    dragTabTo(layout.tab(LEFT, "a"), ...edgePoint(1, WORKSPACE_DROP_EDGE.TOP));
    const created = newGroupId();
    expect(container.querySelector(COLUMN_SELECTOR)).not.toBeNull();
    dragTabTo(layout.tab(created, "a"), tabX(0, 0, TAB_PART.BEFORE), BAR_Y);
    expect(groupIds()).toEqual([LEFT, RIGHT]);
    expect(container.querySelector(COLUMN_SELECTOR)).toBeNull();
    const panes = layout.panes();
    expect(panes.map((el) => el.dataset.chatGroup)).toEqual([LEFT, RIGHT]);
    expect(panes[1]).toHaveClass("border-l");
    expect(panes[1]).not.toHaveClass("border-t");
    expect(paneState(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "a" });
    expect(views.mounts.a).toBe(1);
    expect(views.mounts.c).toBe(1);
  });
});
