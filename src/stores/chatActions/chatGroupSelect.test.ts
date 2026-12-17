/**
 * F18 回归：分栏时「在哪栏点就在哪栏显示」与跨栏去重，用真实 chatStore 走完整动作链。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

/** 切过去时 loadMessages 拿到的合法空分页。 */
const EMPTY_MESSAGES_PAGE = {
  segmentsJson: JSON.stringify([]),
  hasMore: false,
  minSeqNo: null,
  maxSeqNo: null,
  totalCount: 0,
  revision: 0,
};
vi.mock("../../platform/invoke", async () => {
  const actual =
    await vi.importActual<typeof import("../../platform/invoke")>("../../platform/invoke");
  const reply = (cmd: string) =>
    Promise.resolve(cmd === CMD.THREAD_MESSAGES_LOAD_PAGE ? EMPTY_MESSAGES_PAGE : undefined);
  return { ...actual, invokeCmd: reply, invokeCommand: reply };
});
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

import { useChatStore } from "../chatStore";
import { chatGroupActiveId, chatGroupTabs } from "./chatGroupActions";

const LEFT = "left";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d"];

/** 左栏聚焦 [a,b]、当前 a；右栏 [c,d]、当前 d。 */
function seed(
  right: { tabIds: string[]; activeId: string | null } = { tabIds: ["c", "d"], activeId: "d" },
) {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, workspaceUuid: null })),
    subagentTabs: {},
    openTabIds: ["a", "b"],
    activeThreadId: "a",
    chatGroups: [
      { id: LEFT, tabIds: [], activeId: null },
      { id: RIGHT, ...right },
    ],
    focusedChatGroupId: LEFT,
    streamingByThread: {},
    isStreaming: false,
    currentStreamingTurnId: null,
    completedUnreadThreadIds: [],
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

/** 任一对话在所有栏里的标签数都不超过 1。 */
function expectNoDuplicateTabs() {
  const s = useChatStore.getState();
  const all = s.chatGroups.flatMap((group) => chatGroupTabs(s, group.id));
  expect(all).toEqual([...new Set(all)]);
}

beforeEach(() => seed());

describe("selectTabInGroup：在哪栏点就在哪栏显示", () => {
  it("焦点在右栏时点左栏自己的标签：左栏激活它，右栏不变", () => {
    useChatStore.getState().focusChatGroup(RIGHT);
    useChatStore.getState().selectTabInGroup(LEFT, "b");
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "b" });
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d"], activeId: "d" });
  });

  it("同一对话同时开在两栏（遗留数据）：点哪栏激活哪栏，另一栏不动", () => {
    seed({ tabIds: ["b", "d"], activeId: "d" });
    useChatStore.getState().focusChatGroup(RIGHT);
    useChatStore.getState().selectTabInGroup(LEFT, "b");
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "b" });
    expect(pane(RIGHT)).toEqual({ tabIds: ["b", "d"], activeId: "d" });

    useChatStore.getState().selectTabInGroup(RIGHT, "b");
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
    expect(pane(RIGHT)).toEqual({ tabIds: ["b", "d"], activeId: "b" });
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "b" });
  });
});

describe("跨栏去重：入口打开另一栏已有的对话", () => {
  it("侧栏 / 搜索等入口（switchThread）聚焦到已有那一栏并激活，聚焦栏不加标签", () => {
    useChatStore.getState().switchThread("c");
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d"], activeId: "c" });
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b"], activeId: "a" });
    expectNoDuplicateTabs();
  });

  it("本栏历史菜单（selectTabInGroup）选中别栏已有的对话：同样聚焦过去，不重复", () => {
    useChatStore.getState().selectTabInGroup(LEFT, "d");
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
    expect(pane(RIGHT).activeId).toBe("d");
    expect(pane(LEFT).tabIds).toEqual(["a", "b"]);
    expectNoDuplicateTabs();
  });

  it("哪一栏都没开的对话：照常加在聚焦栏", () => {
    seed({ tabIds: ["d"], activeId: "d" });
    useChatStore.getState().switchThread("c");
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b", "c"], activeId: "c" });
    expectNoDuplicateTabs();
  });
});

describe("moveThreadToGroup：拖到指定栏按移动处理", () => {
  it("从右栏移到左栏：左栏追加并激活，右栏移除并改选相邻标签", () => {
    useChatStore.getState().moveThreadToGroup(LEFT, "d");
    expect(useChatStore.getState().focusedChatGroupId).toBe(LEFT);
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b", "d"], activeId: "d" });
    expect(pane(RIGHT)).toEqual({ tabIds: ["c"], activeId: "c" });
    expectNoDuplicateTabs();
  });

  it("原栏被移空时关掉该栏", () => {
    seed({ tabIds: ["d"], activeId: "d" });
    useChatStore.getState().moveThreadToGroup(LEFT, "d");
    expect(useChatStore.getState().chatGroups.map((g) => g.id)).toEqual([LEFT]);
    expect(pane(LEFT)).toEqual({ tabIds: ["a", "b", "d"], activeId: "d" });
  });

  it("原栏是聚焦栏时被移空：同样关栏，焦点落在目标栏", () => {
    seed({ tabIds: ["c", "d"], activeId: "d" });
    useChatStore.setState({ openTabIds: ["a"], activeThreadId: "a" });
    useChatStore.getState().moveThreadToGroup(RIGHT, "a");
    const s = useChatStore.getState();
    expect(s.chatGroups.map((g) => g.id)).toEqual([RIGHT]);
    expect(s.focusedChatGroupId).toBe(RIGHT);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d", "a"], activeId: "a" });
  });

  it("原栏改选的对话消息还没加载：补一次 loadMessages", () => {
    const loadMessages = vi.fn(() => Promise.resolve());
    const { c: _unloaded, ...pages } = useChatStore.getState().renderPagesByThread;
    useChatStore.setState({ loadMessages, renderPagesByThread: pages });
    useChatStore.getState().moveThreadToGroup(LEFT, "d");
    expect(pane(RIGHT)).toEqual({ tabIds: ["c"], activeId: "c" });
    expect(loadMessages).toHaveBeenCalledWith("c");
  });

  it("原栏改选的对话已加载、或被移走的不是原栏当前对话：不补载", () => {
    const loadMessages = vi.fn(() => Promise.resolve());
    useChatStore.setState({ loadMessages });
    useChatStore.getState().moveThreadToGroup(LEFT, "d");
    useChatStore.getState().moveThreadToGroup(RIGHT, "b");
    expect(loadMessages).not.toHaveBeenCalled();
  });
});

describe("两栏都在流式时切换焦点", () => {
  it("streamingByThread 不串，isStreaming 跟着聚焦栏的当前对话走", () => {
    const streaming = {
      a: { turnId: "turn-a", streamId: "stream-a" },
      d: { turnId: "turn-d", streamId: "stream-d" },
    };
    useChatStore.setState({ streamingByThread: streaming });

    useChatStore.getState().selectTabInGroup(RIGHT, "c");
    let s = useChatStore.getState();
    expect(s.streamingByThread).toEqual(streaming);
    expect(s.isStreaming).toBe(false);
    expect(s.currentStreamingTurnId).toBeNull();

    useChatStore.getState().selectTabInGroup(RIGHT, "d");
    s = useChatStore.getState();
    expect(s.isStreaming).toBe(true);
    expect(s.currentStreamingTurnId).toBe("turn-d");

    useChatStore.getState().selectTabInGroup(LEFT, "a");
    s = useChatStore.getState();
    expect(s.focusedChatGroupId).toBe(LEFT);
    expect(s.streamingByThread).toEqual(streaming);
    expect(s.currentStreamingTurnId).toBe("turn-a");
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d"], activeId: "d" });
  });
});
