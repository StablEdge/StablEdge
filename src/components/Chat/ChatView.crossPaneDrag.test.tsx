// @vitest-environment jsdom
/**
 * 分栏时标签跨栏拖动（用户 bug，0.4.5）：真实 chatStore + 真实 ConversationTabs / 拖动底座，
 * 只把 ChatThreadView 换成轻量桩。覆盖插入到指定位置、插入线、本栏排序不变、不误进主从合并态、
 * 从对话跨栏不解除、主对话整组跨栏、落到对话区不移栏、拖空关栏。
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const host = vi.hoisted(() => ({ calls: [] as string[], links: [] as unknown[] }));
vi.mock("../../platform/invoke", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/invoke")>("../../platform/invoke");
  const reply = (cmd: string) => {
    host.calls.push(cmd);
    if (cmd === CMD.THREAD_MESSAGES_LOAD_PAGE) {
      return Promise.resolve({
        segmentsJson: "[]",
        hasMore: false,
        minSeqNo: null,
        maxSeqNo: null,
        totalCount: 0,
        revision: 0,
      });
    }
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
vi.mock("../../features/chat/ChatThreadView", () => ({
  ChatThreadView: ({ threadId, active }: { threadId: string | null; active: boolean }) => (
    <div data-testid="chat-thread" data-active={active ? "true" : "false"}>
      {threadId ?? "draft"}
    </div>
  ),
}));
vi.mock("../../features/media/viewer/MediaViewer", () => ({ MediaViewer: () => null }));
vi.mock("./ChatResourceContextMenu", () => ({ ChatResourceContextMenu: () => null }));
vi.mock("./ChatSelectionToolbar", () => ({ ChatSelectionToolbar: () => null }));

import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId, chatGroupTabs } from "../../stores/chatActions/chatGroupActions";
import { TAB_MERGE_HOVER_MS } from "../../shared/ui/tabDropGeometry";
import { useThreadLinkStore } from "../../features/chat/master-slave/threadLinkStore";
import { useCapsuleStore } from "../../features/chat/master-slave/capsuleStore";
import { linkGroup } from "../../features/chat/master-slave/slaveMenuTestLayout";
import { ChatView } from "./ChatView";
import {
  BODY_Y,
  PANE_WIDTH,
  TAB_HEIGHT,
  TAB_PART,
  dragTabTo,
  endTabDrag,
  layoutPanes,
  startTabDrag,
  tabX,
} from "./chatPaneDragTestLayout";

const LEFT = "left";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d", "m", "s1", "s2"];
const BAR_Y = TAB_HEIGHT / 2;
const INSERT_LINE_SELECTOR = "span.bg-brand-500";

function seed(left: { tabIds: string[]; activeId: string }, right: string[]) {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({
      id,
      title: `T-${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    subagentTabs: {},
    openTabIds: left.tabIds,
    activeThreadId: left.activeId,
    chatGroups: [
      { id: LEFT, tabIds: [], activeId: null },
      { id: RIGHT, tabIds: right, activeId: right[0] ?? null },
    ],
    focusedChatGroupId: LEFT,
    streamingByThread: {},
    completedUnreadThreadIds: [],
    pinnedTabIds: [],
    segmentsByThread: {},
    renderPagesByThread: Object.fromEntries(
      IDS.map((id) => [id, { segments: [], hasMoreBefore: false } as never]),
    ),
    messageLoadStatusByThread: Object.fromEntries(IDS.map((id) => [id, "loaded" as const])),
  });
}

function pane(groupId: string) {
  const s = useChatStore.getState();
  return { tabIds: chatGroupTabs(s, groupId), activeId: chatGroupActiveId(s, groupId) };
}

function useLinks(groups: ReturnType<typeof linkGroup>[]) {
  host.links = groups;
  useThreadLinkStore.setState({
    groups: Object.fromEntries(groups.map((g) => [g.master_thread_id, g])),
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  host.calls = [];
  useLinks([]);
  useThreadLinkStore.setState({ loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
  seed({ tabIds: ["a", "b"], activeId: "a" }, ["c", "d"]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("标签跨栏拖动", () => {
  it("拖到右栏某标签前：在该位置出现并激活，左栏去掉它", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), tabX(1, 1, TAB_PART.BEFORE), BAR_Y);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "a", "d"], activeId: "a" });
    expect(pane(LEFT)).toEqual({ tabIds: ["b"], activeId: "b" });
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
    expect(layout.order(RIGHT)).toEqual(["c", "a", "d"]);
    expect(layout.order(LEFT)).toEqual(["b"]);
  });

  it("拖到右栏某标签后、右栏空白处：分别插到其后、追加到末尾", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "b"), tabX(1, 0, TAB_PART.AFTER), BAR_Y);
    expect(pane(RIGHT).tabIds).toEqual(["c", "b", "d"]);
    dragTabTo(layout.tab(LEFT, "a"), PANE_WIDTH * 2 - TAB_PART.BEFORE, BAR_Y);
    expect(pane(RIGHT).tabIds).toEqual(["c", "b", "d", "a"]);
  });

  it("拖动中对方栏画出插入线，位置在落点标签左边缘", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    const tab = layout.tab(LEFT, "a");
    startTabDrag(tab, tabX(1, 1, TAB_PART.BEFORE), BAR_Y);
    const line = document.body.querySelector<HTMLElement>(INSERT_LINE_SELECTOR);
    expect(line).not.toBeNull();
    expect(line!.style.left).toBe(`${tabX(1, 1, 0)}px`);
    endTabDrag(tab, tabX(1, 1, TAB_PART.BEFORE), BAR_Y);
    expect(document.body.querySelector(INSERT_LINE_SELECTOR)).toBeNull();
  });

  it("本栏内排序行为不变：只在本栏重排，另一栏不动", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), tabX(0, 1, TAB_PART.AFTER), BAR_Y);
    expect(pane(LEFT).tabIds).toEqual(["b", "a"]);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d"], activeId: "c" });
    expect(useChatStore.getState().chatGroups).toHaveLength(2);
  });

  it("对方栏标签中区停留：不进入「设为主从」合并态、不调 link，松手按移栏处理", () => {
    vi.useFakeTimers();
    const link = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ link });
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    const tab = layout.tab(LEFT, "a");
    const x = tabX(1, 0, TAB_PART.MERGE);
    startTabDrag(tab, x, BAR_Y);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS * 2));
    expect(container.querySelector("[data-merge-target]")).toBeNull();
    endTabDrag(tab, x, BAR_Y);
    expect(link).not.toHaveBeenCalled();
    expect(pane(RIGHT).tabIds).toEqual(["c", "a", "d"]);
  });

  it("本栏标签中区停留仍可进入合并态（barId 加前缀后同栏合并照旧）", () => {
    vi.useFakeTimers();
    const link = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ link });
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    const tab = layout.tab(LEFT, "a");
    const x = tabX(0, 1, TAB_PART.MERGE);
    startTabDrag(tab, x, BAR_Y);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS));
    expect(layout.tab(LEFT, "b").dataset.mergeTarget).toBe("ok");
    endTabDrag(tab, x, BAR_Y);
    expect(link).toHaveBeenCalledWith("a", "b");
  });

  it("胶囊里的从对话跨栏：只移它自己，不解除主从（不发 THREAD_LINK_REMOVE）", () => {
    useLinks([linkGroup()]);
    seed({ tabIds: ["m", "s1"], activeId: "s1" }, ["c", "d"]);
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "s1"), tabX(1, 0, TAB_PART.BEFORE), BAR_Y);
    expect(pane(RIGHT)).toEqual({ tabIds: ["s1", "c", "d"], activeId: "s1" });
    expect(pane(LEFT).tabIds).toEqual(["m"]);
    expect(host.calls).not.toContain(CMD.THREAD_LINK_REMOVE);
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(2);
  });

  it("拖主对话（胶囊）跨栏：开着的从对话整组搬过去，关系保持，目标栏重新组成胶囊", () => {
    useLinks([linkGroup()]);
    useCapsuleStore.setState({ records: { m: { expanded: true } } });
    seed({ tabIds: ["a", "m", "s1", "s2"], activeId: "m" }, ["c", "d"]);
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "m"), tabX(1, 1, TAB_PART.BEFORE), BAR_Y);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "m", "s1", "s2", "d"], activeId: "m" });
    expect(pane(LEFT)).toEqual({ tabIds: ["a"], activeId: "a" });
    expect(host.calls).not.toContain(CMD.THREAD_LINK_REMOVE);
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(2);
    const capsule = layout.panes()[1].querySelector('[data-testid="master-capsule"]');
    expect(capsule).not.toBeNull();
    expect(layout.order(RIGHT)).toEqual(["c", "m", "s1", "s2", "d"]);
    expect(layout.panes()[0].querySelector('[data-testid="master-capsule"]')).toBeNull();
  });

  it("落到对方栏的对话区（不在标签栏上）：不移栏", () => {
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), PANE_WIDTH + PANE_WIDTH / 2, BODY_Y);
    expect(pane(LEFT).tabIds).toEqual(["a", "b"]);
    expect(pane(RIGHT).tabIds).toEqual(["c", "d"]);
  });
});

describe("拖空关栏", () => {
  it("右栏唯一的标签拖到左栏：右栏关闭，退回单栏，剩下的窗格占满宽度", () => {
    seed({ tabIds: ["a", "b"], activeId: "a" }, ["c"]);
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(RIGHT, "c"), tabX(0, 0, TAB_PART.BEFORE), BAR_Y);
    const s = useChatStore.getState();
    expect(s.chatGroups.map((g) => g.id)).toEqual([LEFT]);
    expect(s.focusedChatGroupId).toBe(LEFT);
    expect(pane(LEFT)).toEqual({ tabIds: ["c", "a", "b"], activeId: "c" });
    const panes = layout.panes();
    expect(panes).toHaveLength(1);
    expect(panes[0]).toHaveClass("flex-1");
    expect(panes[0]).not.toHaveClass("border-l");
    expect(container.querySelector('[data-testid="chat-group-close"]')).toBeNull();
  });

  it("左栏唯一的标签拖到右栏：左栏关闭，右栏成为唯一一栏且不再带分隔线", () => {
    seed({ tabIds: ["a"], activeId: "a" }, ["c", "d"]);
    const { container } = render(<ChatView />);
    const layout = layoutPanes(container);
    dragTabTo(layout.tab(LEFT, "a"), tabX(1, 2, TAB_PART.BEFORE), BAR_Y);
    expect(useChatStore.getState().chatGroups.map((g) => g.id)).toEqual([RIGHT]);
    const panes = layout.panes();
    expect(panes).toHaveLength(1);
    expect(panes[0].dataset.chatGroup).toBe(RIGHT);
    expect(panes[0]).not.toHaveClass("border-l");
    expect(pane(RIGHT).tabIds).toEqual(["c", "d", "a"]);
  });
});
