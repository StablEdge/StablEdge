import { beforeEach, describe, expect, it, vi } from "vitest";

const syncForThread = vi.fn(async () => {});
vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ syncForThread }) },
}));
const closeAgentTerminals = vi.hoisted(() => vi.fn());
vi.mock("./agentTerminalCleanup", () => ({
  closeAgentTerminalsOnTabClose: closeAgentTerminals,
}));

import type { ChatState } from "../chatState";
import {
  CHAT_GROUPS_MAX,
  chatGroupActiveId,
  chatGroupTabs,
  createChatGroupActions,
  initialChatGroups,
  visibleChatThreadIds,
  withoutThreadInGroups,
} from "./chatGroupActions";

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    threads: [
      { id: "a", title: "", workspaceUuid: "ws-a" },
      { id: "b", title: "", workspaceUuid: "ws-b" },
    ],
    subagentTabs: {},
    streamingByThread: {},
    draftWorkspaceUuid: null,
    activeThreadId: "a",
    openTabIds: ["a"],
    ...initialChatGroups(),
    ...initial,
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  let seq = 0;
  state.switchThread = vi.fn((id: string) =>
    set((s) => ({
      activeThreadId: id,
      openTabIds: s.openTabIds.includes(id) ? s.openTabIds : [...s.openTabIds, id],
    })),
  );
  state.createThread = vi.fn(() => {
    const id = `new-${++seq}`;
    set((s) => ({ activeThreadId: id, openTabIds: [...s.openTabIds, id] }));
    return id;
  });
  state.closeTab = vi.fn((id: string) =>
    set((s) => {
      const openTabIds = s.openTabIds.filter((t) => t !== id);
      return {
        openTabIds,
        activeThreadId: s.activeThreadId === id ? (openTabIds[0] ?? null) : s.activeThreadId,
      };
    }),
  );
  Object.assign(state, createChatGroupActions(set as never, get as never));
  return { get };
}

beforeEach(() => {
  syncForThread.mockClear();
  closeAgentTerminals.mockClear();
});

describe("chat groups", () => {
  it("向右拆分：新栏插在聚焦栏右侧、成为聚焦栏，并按原栏项目建新对话", () => {
    const { get } = makeStore();
    const id = get().splitChatGroup();
    const s = get();
    expect(s.chatGroups.map((g) => g.id)).toEqual(["chat-group-0", id]);
    expect(s.focusedChatGroupId).toBe(id);
    expect(s.createThread).toHaveBeenCalledWith("ws-a");
    expect(chatGroupTabs(s, id!)).toEqual(["new-1"]);
    // 原栏的实时状态被写回快照。
    expect(chatGroupTabs(s, "chat-group-0")).toEqual(["a"]);
    expect(chatGroupActiveId(s, "chat-group-0")).toBe("a");
    expect(visibleChatThreadIds(s).sort()).toEqual(["a", "new-1"]);
  });

  it("带 threadId 拆分：把该对话移到右侧新栏，不新建对话；原栏只剩一条时不拆", () => {
    const { get } = makeStore({ openTabIds: ["a", "b"], activeThreadId: "b" });
    const id = get().splitChatGroup("b");
    const s = get();
    expect(s.createThread).not.toHaveBeenCalled();
    expect(s.focusedChatGroupId).toBe(id);
    expect(chatGroupTabs(s, id!)).toEqual(["b"]);
    expect(chatGroupTabs(s, "chat-group-0")).toEqual(["a"]);
    expect(s.activeThreadId).toBe("b");

    get().focusChatGroup("chat-group-0");
    expect(get().splitChatGroup("a")).toBeNull();
  });

  it("聚焦切换换入目标栏的标签与当前对话，并走 switchThread", () => {
    const { get } = makeStore();
    const right = get().splitChatGroup()!;
    get().focusChatGroup("chat-group-0");
    let s = get();
    expect(s.activeThreadId).toBe("a");
    expect(s.openTabIds).toEqual(["a"]);
    expect(s.switchThread).toHaveBeenLastCalledWith("a", "group-focus");
    expect(chatGroupTabs(s, right)).toEqual(["new-1"]);

    get().focusChatGroup(right);
    s = get();
    expect(s.activeThreadId).toBe("new-1");
  });

  it("最多三栏", () => {
    const { get } = makeStore();
    for (let i = 1; i < CHAT_GROUPS_MAX; i++) expect(get().splitChatGroup()).not.toBeNull();
    expect(get().splitChatGroup()).toBeNull();
    expect(get().chatGroups).toHaveLength(CHAT_GROUPS_MAX);
  });

  it("多栏时关掉某栏最后一个标签即关闭该栏，焦点落到相邻栏", () => {
    const { get } = makeStore();
    const right = get().splitChatGroup()!;
    get().closeTabInGroup(right, "new-1");
    const s = get();
    expect(s.chatGroups.map((g) => g.id)).toEqual(["chat-group-0"]);
    expect(s.focusedChatGroupId).toBe("chat-group-0");
    expect(s.activeThreadId).toBe("a");
    expect(s.closeTab).not.toHaveBeenCalled();
  });

  it("单栏时关标签照常走 closeTab，栏保留", () => {
    const { get } = makeStore();
    get().closeTabInGroup("chat-group-0", "a");
    expect(get().closeTab).toHaveBeenCalledWith("a");
    expect(get().chatGroups).toHaveLength(1);
  });

  it("关闭标签时收尾该对话的 Agent 终端，并带上是否有在途流", () => {
    const { get } = makeStore({
      openTabIds: ["a", "b"],
      streamingByThread: { b: { turnId: "t", streamId: "s" } },
    });
    get().closeTabInGroup("chat-group-0", "a");
    get().closeTabInGroup("chat-group-0", "b");
    expect(closeAgentTerminals.mock.calls).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it("拆栏挪标签不算关闭，不收尾终端", () => {
    const { get } = makeStore({ openTabIds: ["a", "b"], activeThreadId: "b" });
    get().splitChatGroup("b");
    expect(closeAgentTerminals).not.toHaveBeenCalled();
  });

  it("关闭非聚焦栏不动聚焦栏；只剩一栏时不可关闭", () => {
    const { get } = makeStore();
    const right = get().splitChatGroup()!;
    get().focusChatGroup("chat-group-0");
    get().closeChatGroup(right);
    expect(get().chatGroups).toHaveLength(1);
    expect(get().activeThreadId).toBe("a");
    get().closeChatGroup("chat-group-0");
    expect(get().chatGroups).toHaveLength(1);
  });

  it("关整栏关成功后，栏里每个标签都收尾 Agent 终端，并带上是否有在途流", () => {
    const { get } = makeStore({
      chatGroups: [
        { id: "chat-group-0", tabIds: [], activeId: null },
        { id: "g1", tabIds: ["b", "c"], activeId: "b" },
      ],
      streamingByThread: { c: { turnId: "t", streamId: "s" } },
    });
    get().closeChatGroup("g1");
    expect(closeAgentTerminals.mock.calls).toEqual([
      ["b", false],
      ["c", true],
    ]);
  });

  it("关的是聚焦栏：只收尾这一栏的标签，邻栏的不动", () => {
    const { get } = makeStore();
    const right = get().splitChatGroup()!;
    get().closeChatGroup(right);
    expect(closeAgentTerminals.mock.calls).toEqual([["new-1", false]]);
  });

  it("只剩一栏关不掉时不收尾终端", () => {
    const { get } = makeStore();
    get().closeChatGroup("chat-group-0");
    expect(closeAgentTerminals).not.toHaveBeenCalled();
  });

  it("删除对话时从非聚焦栏移除并改选其剩余标签", () => {
    const { get } = makeStore({
      chatGroups: [
        { id: "chat-group-0", tabIds: [], activeId: null },
        { id: "g1", tabIds: ["b", "a"], activeId: "b" },
      ],
    });
    expect(withoutThreadInGroups(get(), "b")).toEqual([
      { id: "chat-group-0", tabIds: [], activeId: null },
      { id: "g1", tabIds: ["a"], activeId: "a" },
    ]);
  });
});
