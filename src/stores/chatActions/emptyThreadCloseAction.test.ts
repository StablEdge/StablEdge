// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ syncForThread: vi.fn(async () => {}) }) },
}));
vi.mock("./agentTerminalCleanup", () => ({ closeAgentTerminalsOnTabClose: vi.fn() }));
const listWindowThreadOwners = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("../../platform/windowIdentity", () => ({
  listWindowThreadOwners,
  currentWindowLabel: () => "main",
  focusThreadWindow: vi.fn(),
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve([])),
  CommandError: { is: () => false },
}));
const warn = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({
  logger: { warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import type { ChatState } from "../chatState";
import { createChatGroupActions, initialChatGroups } from "./chatGroupActions";
import { registerComposerRoot } from "../../features/chat/composerRoots";
import { useThreadLinkStore } from "../../features/chat/master-slave/threadLinkStore";
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";
import { useBackgroundSubagentStore } from "../../features/background-subagents/backgroundSubagentStore";
import { useRemoteTurnStore } from "../../features/remote-control/remoteTurnStore";
import { useThreadOwnersStore } from "../../features/multi-window/threadOwnersStore";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { writeComposerDraft } from "../../features/chat/draft/composerDraftStorage";
import { queueComposerInsert } from "../../features/chat/composerInsert";

const G = "chat-group-0";

function makeStore(initial: Partial<ChatState> = {}, emptyId = "e") {
  let state = {
    threads: [
      { id: "a", title: "a", msgCount: 3, workspaceUuid: null },
      { id: emptyId, title: "", msgCount: 0, workspaceUuid: null },
    ],
    subagentTabs: {},
    streamingByThread: {},
    segmentsByThread: { [emptyId]: [] },
    renderPagesByThread: {},
    messageLoadStatusByThread: { [emptyId]: "loaded" },
    modeTransitioningByThread: {},
    pinnedTabIds: [],
    draftWorkspaceUuid: null,
    activeThreadId: emptyId,
    openTabIds: ["a", emptyId],
    ...initialChatGroups(),
    ...initial,
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  state.switchThread = vi.fn();
  state.closeTab = vi.fn((id: string) =>
    set((s) => {
      const openTabIds = s.openTabIds.filter((t) => t !== id);
      return {
        openTabIds,
        activeThreadId: s.activeThreadId === id ? (openTabIds[0] ?? null) : s.activeThreadId,
      };
    }),
  );
  state.deleteThread = vi.fn(async () => {});
  Object.assign(state, createChatGroupActions(set as never, get as never));
  return { get };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function closeAndSettle(get: () => ChatState, id = "e"): Promise<void> {
  get().closeTabInGroup(G, id);
  await settle();
}

const cleanups: Array<() => void> = [];

beforeEach(() => {
  listWindowThreadOwners.mockReset();
  listWindowThreadOwners.mockResolvedValue([]);
  warn.mockClear();
  localStorage.clear();
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  useThreadLinkStore.setState({ groups: {} });
  usePluginActivationStore.setState({ activatedByThread: {}, surfaceAnchors: {} });
  useThreadWorktreeStore.setState({ byThread: {} });
  useBackgroundSubagentStore.setState({ byThread: {} });
  useRemoteTurnStore.setState({ busyThreads: {} });
  useThreadOwnersStore.setState({ owners: {} });
  useQueuedMessageStore.setState({ queueByThread: {} });
});

function mountComposer(threadId: string, html: string): void {
  const root = document.createElement("div");
  root.innerHTML = html;
  cleanups.push(registerComposerRoot(threadId, () => root));
}

describe("closeTabInGroup 关闭空对话即删（Q349）", () => {
  it("全部条件满足：关标签并调用 deleteThread", async () => {
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().openTabIds).toEqual(["a"]);
    expect(get().deleteThread).toHaveBeenCalledWith("e");
  });

  it("删除失败：只记日志，标签照常关闭", async () => {
    const { get } = makeStore();
    vi.mocked(get().deleteThread).mockRejectedValueOnce(new Error("boom"));
    await closeAndSettle(get);
    expect(get().openTabIds).toEqual(["a"]);
    expect(warn).toHaveBeenCalled();
  });

  it("有消息的对话不删", async () => {
    const { get } = makeStore();
    await closeAndSettle(get, "a");
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  type Case = [string, () => { get: () => ChatState }];
  const keep: Case[] = [
    [
      "宿主 msgCount > 0",
      () =>
        makeStore({
          threads: [{ id: "e", title: "", msgCount: 1 }] as never,
        }),
    ],
    [
      "已载入一条系统注入的可见消息",
      () =>
        makeStore({
          segmentsByThread: { e: [{ id: "s", role: "system" }] } as never,
        }),
    ],
    [
      "分页里有消息（含仅可见注入）",
      () =>
        makeStore({
          renderPagesByThread: { e: { segments: [], totalCount: 1 } } as never,
        }),
    ],
    ["消息还没载入", () => makeStore({ messageLoadStatusByThread: {} })],
    [
      "自己是 fork 出来的",
      () =>
        makeStore({
          threads: [{ id: "e", title: "", msgCount: 0, forkedFrom: { threadId: "a" } }] as never,
        }),
    ],
    [
      "被别的对话 fork",
      () =>
        makeStore({
          threads: [
            { id: "e", title: "", msgCount: 0 },
            { id: "f", title: "", msgCount: 2, forkedFrom: { threadId: "e" } },
          ] as never,
        }),
    ],
    [
      "侧栏置顶",
      () => makeStore({ threads: [{ id: "e", title: "", msgCount: 0, isPinned: true }] as never }),
    ],
    ["标签前置", () => makeStore({ pinnedTabIds: ["e"] })],
    [
      "另一栏也开着",
      () =>
        makeStore({
          chatGroups: [
            { id: G, tabIds: [], activeId: null },
            { id: "g2", tabIds: ["e"], activeId: "e" },
          ],
        }),
    ],
    [
      "在途流",
      () => makeStore({ streamingByThread: { e: { turnId: "t", streamId: "s" } } as never }),
    ],
    [
      "有子代理标签",
      () =>
        makeStore({
          subagentTabs: { s1: { threadId: "s1", parentThreadId: "e" } } as never,
        }),
    ],
    ["远端渠道对话", () => makeStore({}, "channel-wechat-abc")],
  ];

  it.each(keep)("%s 时不删", async (_name, build) => {
    const { get } = build();
    const id = get().threads.find((t) => t.msgCount === 0)?.id ?? "e";
    await closeAndSettle(get, id);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("关掉后别的窗口已打开它时不删", async () => {
    listWindowThreadOwners.mockResolvedValue([{ thread_id: "e", window_label: "workspace-2" }]);
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("别的窗口只开着其它对话时照删", async () => {
    listWindowThreadOwners.mockResolvedValue([{ thread_id: "a", window_label: "workspace-2" }]);
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(listWindowThreadOwners).toHaveBeenCalled();
    expect(get().deleteThread).toHaveBeenCalledWith("e");
  });

  it("输入框有文字时不删", async () => {
    mountComposer("e", "hello");
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("输入框只有附件 / 引用 chip 时不删", async () => {
    mountComposer("e", '<span contenteditable="false" data-file-id="f1"></span>');
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("落盘草稿还在时不删", async () => {
    writeComposerDraft("e", "draft");
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("有排队等输入框挂载的引用时不删", async () => {
    queueComposerInsert("e", "quote");
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("有排队待发的消息时不删", async () => {
    useQueuedMessageStore.setState({ queueByThread: { e: [{ id: "q", options: {} }] } as never });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("后台子代理在跑时不删", async () => {
    useBackgroundSubagentStore.setState({
      byThread: { e: { running: [{ worker_id: "w" }] as never, undelivered: 0 } },
    });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("远端轮次在跑时不删", async () => {
    useRemoteTurnStore.setState({ busyThreads: { e: true } });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("绑定了插件时不删", async () => {
    usePluginActivationStore.setState({ activatedByThread: { e: ["p1"] } });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("在主从关系里时不删", async () => {
    useThreadLinkStore.setState({
      groups: {
        a: { master_thread_id: "a", slaves: [{ thread_id: "e", sort_order: 0 }] },
      } as never,
    });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("有工作树时不删", async () => {
    useThreadWorktreeStore.setState({ byThread: { e: { threadId: "e" } } as never });
    const { get } = makeStore();
    await closeAndSettle(get);
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("关闭后、删除前又发了消息：再判一次，不删", async () => {
    const { get } = makeStore();
    get().closeTabInGroup(G, "e");
    get().segmentsByThread.e = [{ id: "u", role: "user" }] as never;
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });
});
