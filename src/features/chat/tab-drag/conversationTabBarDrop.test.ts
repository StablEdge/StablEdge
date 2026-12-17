/** 对话标签落在标签栏：barId 编解码、非对话栏不处理、本栏转交排序、跨栏移栏后排到落点。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const EMPTY_MESSAGES_PAGE = {
  segmentsJson: JSON.stringify([]),
  hasMore: false,
  minSeqNo: null,
  maxSeqNo: null,
  totalCount: 0,
  revision: 0,
};
vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  const reply = (cmd: string) =>
    Promise.resolve(cmd === CMD.THREAD_MESSAGES_LOAD_PAGE ? EMPTY_MESSAGES_PAGE : undefined);
  return { ...actual, invokeCmd: reply, invokeCommand: reply };
});
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

import { useChatStore } from "../../../stores/chatStore";
import { chatGroupActiveId, chatGroupTabs } from "../../../stores/chatActions/chatGroupActions";
import { useThreadLinkStore } from "../master-slave/threadLinkStore";
import { useCapsuleStore } from "../master-slave/capsuleStore";
import { linkGroup } from "../master-slave/slaveMenuTestLayout";
import {
  CHAT_TAB_BAR_PREFIX,
  chatTabBarId,
  dropConversationTabOnBar,
  groupIdOfChatTabBar,
} from "./conversationTabBarDrop";

const LEFT = "left";
const RIGHT = "right";
const IDS = ["a", "b", "c", "d", "m", "s1", "s2"];

function seed(left: string[], right: string[]) {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, workspaceUuid: null })),
    subagentTabs: {},
    openTabIds: left,
    activeThreadId: left[0],
    chatGroups: [
      { id: LEFT, tabIds: [], activeId: null },
      { id: RIGHT, tabIds: right, activeId: right[0] },
    ],
    focusedChatGroupId: LEFT,
    streamingByThread: {},
    completedUnreadThreadIds: [],
    pinnedTabIds: [],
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

const reorderInPlace = vi.fn();

function drop(dragId: string, targetBarId: string, targetId: string | null, before = true) {
  dropConversationTabOnBar({
    dragId,
    sourceGroupId: LEFT,
    targetBarId,
    targetId,
    placement: before ? "before" : "after",
    reorderInPlace,
  });
}

beforeEach(() => {
  seed(["a", "b"], ["c", "d"]);
  reorderInPlace.mockClear();
  useThreadLinkStore.setState({ groups: {}, loaded: true, notice: null });
  useCapsuleStore.setState({ records: {} });
});

describe("对话标签栏 barId", () => {
  it("带前缀编码，解码只认对话栏", () => {
    expect(chatTabBarId(RIGHT)).toBe(`${CHAT_TAB_BAR_PREFIX}${RIGHT}`);
    expect(groupIdOfChatTabBar(chatTabBarId(RIGHT))).toBe(RIGHT);
    expect(groupIdOfChatTabBar("terminal-group:main")).toBeNull();
    expect(groupIdOfChatTabBar("workspace-tabs")).toBeNull();
  });
});

describe("dropConversationTabOnBar", () => {
  it("落在编辑器 / 终端等非对话栏：什么都不做", () => {
    drop("a", "terminal-group:main", null);
    expect(reorderInPlace).not.toHaveBeenCalled();
    expect(pane(LEFT).tabIds).toEqual(["a", "b"]);
    expect(pane(RIGHT).tabIds).toEqual(["c", "d"]);
  });

  it("落在本栏：原样转交本栏排序；落回自己或本栏空白不排", () => {
    drop("a", chatTabBarId(LEFT), "b", false);
    expect(reorderInPlace).toHaveBeenCalledWith("a", "b", "after");
    reorderInPlace.mockClear();
    drop("a", chatTabBarId(LEFT), "a");
    drop("a", chatTabBarId(LEFT), null);
    expect(reorderInPlace).not.toHaveBeenCalled();
  });

  it("落在别的对话栏某标签前：移过去排到落点并激活，原栏去掉它", () => {
    drop("a", chatTabBarId(RIGHT), "d");
    expect(reorderInPlace).not.toHaveBeenCalled();
    expect(useChatStore.getState().focusedChatGroupId).toBe(RIGHT);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "a", "d"], activeId: "a" });
    expect(pane(LEFT)).toEqual({ tabIds: ["b"], activeId: "b" });
  });

  it("落在别的对话栏空白处：追加到末尾", () => {
    drop("b", chatTabBarId(RIGHT), null);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "d", "b"], activeId: "b" });
  });

  it("原栏被拖空：关掉原栏", () => {
    seed(["a"], ["c", "d"]);
    drop("a", chatTabBarId(RIGHT), "c");
    expect(useChatStore.getState().chatGroups.map((g) => g.id)).toEqual([RIGHT]);
    expect(pane(RIGHT)).toEqual({ tabIds: ["a", "c", "d"], activeId: "a" });
  });

  it("拖主对话跨栏：原栏开着的从对话整组随行、紧跟主标签，关系不动，最后激活主对话", () => {
    useThreadLinkStore.setState({ groups: { m: linkGroup() } });
    const unlink = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ unlink });
    seed(["a", "m", "s1", "s2"], ["c", "d"]);
    drop("m", chatTabBarId(RIGHT), "d");
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "m", "s1", "s2", "d"], activeId: "m" });
    expect(pane(LEFT).tabIds).toEqual(["a"]);
    expect(unlink).not.toHaveBeenCalled();
    expect(useThreadLinkStore.getState().groups.m?.slaves).toHaveLength(2);
  });

  it("拖单个从对话跨栏：只移它自己，目标栏没有主对话时按普通标签排、不解除", () => {
    useThreadLinkStore.setState({ groups: { m: linkGroup() } });
    const unlink = vi.fn(() => Promise.resolve(true));
    useThreadLinkStore.setState({ unlink });
    seed(["m", "s1"], ["c", "d"]);
    useChatStore.setState({ activeThreadId: "s1" });
    drop("s1", chatTabBarId(RIGHT), "c", false);
    expect(pane(RIGHT)).toEqual({ tabIds: ["c", "s1", "d"], activeId: "s1" });
    expect(pane(LEFT).tabIds).toEqual(["m"]);
    expect(unlink).not.toHaveBeenCalled();
  });
});
