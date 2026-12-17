// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ syncForThread: vi.fn(async () => {}) }) },
}));
vi.mock("./agentTerminalCleanup", () => ({ closeAgentTerminalsOnTabClose: vi.fn() }));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve([])),
  CommandError: { is: () => false },
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import type { ChatGroup, ChatState } from "../chatState";
import { createChatGroupActions } from "./chatGroupActions";
import { registerComposerRoot } from "../../features/chat/composerRoots";
import { serializeFileMarker } from "../../components/Chat/chatInput/fileMarker";
import { composerDraftKey } from "../../features/chat/draft/composerDraftStorage";
import {
  stashComposerSnapshot,
  useComposerDraftStore,
  type ComposerSnapshot,
} from "../../features/chat/draft/composerDraftStore";
import { COMPOSER_DRAFT_MAX_CHARS } from "../../features/chat/draft/constants";
import { markThreadComposerPending } from "../../features/chat/keep-alive/threadKeepAlive";

/**
 * Q349 回归（11-18）：「向右分栏」会新建一条空对话，点栏右上角 × 关整栏（closeChatGroup）
 * 当初没走空对话判定，对话一直留在侧栏。另补：后台标签卸载后只剩内存里的草稿副本时要保留。
 */
const LEFT = "chat-group-0";
const RIGHT = "chat-group-right";
const EMPTY = "e";
const CHATTED = "a";

interface Layout {
  focused: string;
  groups: ChatGroup[];
  openTabIds: string[];
  activeThreadId: string | null;
}

/** 左栏开着聊过的 a；右栏是分栏新建的空对话 e，默认聚焦右栏。 */
function splitLayout(overrides: Partial<Layout> = {}): Layout {
  return {
    focused: RIGHT,
    groups: [
      { id: LEFT, tabIds: [CHATTED], activeId: CHATTED },
      { id: RIGHT, tabIds: [], activeId: null },
    ],
    openTabIds: [EMPTY],
    activeThreadId: EMPTY,
    ...overrides,
  };
}

function makeStore(layout: Layout = splitLayout(), extraEmpty: string[] = []) {
  const empties = [EMPTY, ...extraEmpty];
  let state = {
    threads: [
      { id: CHATTED, title: "a", msgCount: 3, workspaceUuid: "ws-1" },
      ...empties.map((id) => ({ id, title: "", msgCount: 0, workspaceUuid: "ws-1" })),
    ],
    subagentTabs: {},
    streamingByThread: {},
    segmentsByThread: Object.fromEntries(empties.map((id) => [id, []])),
    renderPagesByThread: {},
    messageLoadStatusByThread: Object.fromEntries(empties.map((id) => [id, "loaded"])),
    modeTransitioningByThread: {},
    pinnedTabIds: [],
    draftWorkspaceUuid: null,
    chatGroups: layout.groups,
    focusedChatGroupId: layout.focused,
    openTabIds: layout.openTabIds,
    activeThreadId: layout.activeThreadId,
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

const BLANK_COMPOSERS: Array<[string, string]> = [
  ["只有空白", "  \n "],
  ["只有换行占位", "<br>"],
];

const MEMORY_ONLY_DRAFTS: Array<[string, ComposerSnapshot]> = [
  ["超过落盘上限的长草稿", { text: "长".repeat(COMPOSER_DRAFT_MAX_CHARS + 1), quotedText: "" }],
  ["只有引用", { text: "", quotedText: "引用的一段" }],
];

/** 只拖了一个附件、没打字时的草稿原文：附件 chip 序列化成文件标记。 */
const FILE_ONLY_DRAFT = serializeFileMarker({ id: "f1", name: "a.png", path: "C:/tmp/a.png" });

const cleanups: Array<() => void> = [];

function mountComposer(threadId: string, html: string): void {
  const root = document.createElement("div");
  root.innerHTML = html;
  cleanups.push(registerComposerRoot(threadId, () => root));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  useComposerDraftStore.setState({ byKey: {} });
  markThreadComposerPending(EMPTY, false);
});

describe("关整栏（closeChatGroup）也删没聊过的空对话", () => {
  it("分栏新建的空对话，点聚焦栏的 × 关整栏：删除", async () => {
    const { get } = makeStore();
    get().closeChatGroup(RIGHT);
    await settle();
    expect(get().chatGroups.map((group) => group.id)).toEqual([LEFT]);
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("关的是没聚焦的那一栏：照样删除", async () => {
    const { get } = makeStore(
      splitLayout({
        focused: LEFT,
        groups: [
          { id: LEFT, tabIds: [], activeId: null },
          { id: RIGHT, tabIds: [EMPTY], activeId: EMPTY },
        ],
        openTabIds: [CHATTED],
        activeThreadId: CHATTED,
      }),
    );
    get().closeChatGroup(RIGHT);
    await settle();
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("栏里既有聊过的也有空的：只删空的", async () => {
    const { get } = makeStore(splitLayout({ openTabIds: [CHATTED, EMPTY] }));
    get().closeChatGroup(RIGHT);
    await settle();
    expect(get().deleteThread).toHaveBeenCalledTimes(1);
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("只剩一栏时关栏不生效，也不删", async () => {
    const { get } = makeStore(
      splitLayout({ focused: LEFT, groups: [{ id: LEFT, tabIds: [], activeId: null }] }),
    );
    get().closeChatGroup(LEFT);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("空对话在另一栏也开着：不删", async () => {
    const { get } = makeStore(
      splitLayout({
        groups: [
          { id: LEFT, tabIds: [CHATTED, EMPTY], activeId: CHATTED },
          { id: RIGHT, tabIds: [], activeId: null },
        ],
      }),
    );
    get().closeChatGroup(RIGHT);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("关栏时输入框里有字：不删", async () => {
    mountComposer(EMPTY, "写了一半");
    const { get } = makeStore();
    get().closeChatGroup(RIGHT);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });
});

describe("各关闭入口与非内容状态", () => {
  // 标签 ×、中键、右键「关闭 / 关闭其他 / 关闭右侧 / 关闭全部」都经 closeTabInGroup；
  // 对话标签没有绑 Ctrl+W。
  it("分栏里关最后一个标签：关栏并删除", async () => {
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().chatGroups.map((group) => group.id)).toEqual([LEFT]);
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("右键「关闭其他」逐个关掉多个空对话：每个都删", async () => {
    const { get } = makeStore(splitLayout({ openTabIds: [EMPTY, "e2", CHATTED] }), ["e2"]);
    for (const id of [EMPTY, "e2"]) get().closeTabInGroup(RIGHT, id);
    await settle();
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
    expect(get().deleteThread).toHaveBeenCalledWith("e2");
  });

  it.each(BLANK_COMPOSERS)("输入框%s：不算草稿，照删", async (_name, html) => {
    mountComposer(EMPTY, html);
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("内存草稿副本只有空白：不算草稿，照删", async () => {
    stashComposerSnapshot(composerDraftKey(EMPTY), { text: "   ", quotedText: " " });
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().deleteThread).toHaveBeenCalledWith(EMPTY);
  });

  it("附件还在复制、输入框里还没有 chip：不删", async () => {
    markThreadComposerPending(EMPTY, true);
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it("只有附件 chip、没有文字（输入框已卸载，内存副本里是文件标记）：不删", async () => {
    stashComposerSnapshot(composerDraftKey(EMPTY), { text: FILE_ONLY_DRAFT, quotedText: "" });
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });

  it.each(MEMORY_ONLY_DRAFTS)("只剩内存草稿副本（%s）：不删", async (_name, snapshot) => {
    stashComposerSnapshot(composerDraftKey(EMPTY), snapshot);
    const { get } = makeStore();
    get().closeTabInGroup(RIGHT, EMPTY);
    await settle();
    expect(get().deleteThread).not.toHaveBeenCalled();
  });
});
