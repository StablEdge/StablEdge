// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { createSegment } from "../../../stores/renderTurns";
import { useBackgroundSubagentStore } from "../../background-subagents/backgroundSubagentStore";
import { useTerminalStore } from "../../../stores/terminalStore";
import { FOLD_BLOCK_REASON } from "../tab-fold/tabFoldRules";
import { IDLE_CLOSE_BLOCK_REASON, IDLE_TAB_UNVIEWED_MS } from "./constants";
import { idleCloseBlockReason, idleClosableIds, type IdleTabFacts } from "./tabIdleRules";
import { closeIdleTabs } from "./tabIdleActions";
import { lastVisibleAtOf, recordVisibleChange, resetTabViewClockForTest } from "./tabViewClock";

vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["active", "idle1", "idle2", "pinned", "broken", "asking"];

function seed() {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, workspaceUuid: null })),
    subagentTabs: {},
    openTabIds: [...IDS],
    activeThreadId: "active",
    ...initialChatGroups(),
    streamingByThread: {},
    modeTransitioningByThread: {},
    completedUnreadThreadIds: [],
    interruptedThreadIds: ["broken"],
    pinnedTabIds: ["pinned"],
    segmentsByThread: {},
    // 没水合的对话只有渲染页：待答卡片也得从渲染页里读出来。
    renderPagesByThread: Object.fromEntries(
      IDS.map((id) => [
        id,
        {
          segments:
            id === "asking"
              ? [
                  createSegment("asking", "turn-a", 1, "assistant", "ask_question", "", {
                    metadata: { questionId: "q1" },
                  }),
                ]
              : [],
          hasMoreBefore: false,
        } as never,
      ]),
    ),
    messageLoadStatusByThread: Object.fromEntries(IDS.map((id) => [id, "loaded" as const])),
  });
}

const FREE: IdleTabFacts = {
  foldBlock: null,
  visible: false,
  interrupted: false,
  tabPinned: false,
  inCapsule: false,
  hasDraft: () => false,
  lastVisibleAt: undefined,
};

beforeEach(() => {
  localStorage.clear();
  resetTabViewClockForTest();
  useBackgroundSubagentStore.setState({ byThread: {} });
  useTerminalStore.setState({ sessions: [] });
  seed();
});

afterEach(() => vi.useRealTimers());

describe("关闭空闲对话的判定", () => {
  it("折叠的拦截原因照用，另拦屏幕上、中断、前置、主从、最近看过和有草稿的", () => {
    const now = 10 * IDLE_TAB_UNVIEWED_MS;
    const block = (patch: Partial<IdleTabFacts>) =>
      idleCloseBlockReason({ ...FREE, ...patch }, now);
    expect(block({})).toBeNull();
    expect(block({ foldBlock: FOLD_BLOCK_REASON.UNREAD })).toBe(FOLD_BLOCK_REASON.UNREAD);
    expect(block({ visible: true })).toBe(IDLE_CLOSE_BLOCK_REASON.VISIBLE);
    expect(block({ interrupted: true })).toBe(IDLE_CLOSE_BLOCK_REASON.INTERRUPTED);
    expect(block({ tabPinned: true })).toBe(IDLE_CLOSE_BLOCK_REASON.PINNED);
    expect(block({ inCapsule: true })).toBe(IDLE_CLOSE_BLOCK_REASON.CAPSULE);
    expect(block({ hasDraft: () => true })).toBe(IDLE_CLOSE_BLOCK_REASON.DRAFT);
    expect(block({ lastVisibleAt: now - IDLE_TAB_UNVIEWED_MS + 1 })).toBe(
      IDLE_CLOSE_BLOCK_REASON.RECENT,
    );
    expect(block({ lastVisibleAt: now - IDLE_TAB_UNVIEWED_MS })).toBeNull();
  });

  it("本栏里只挑出空闲的；本次运行没看过的算空闲", () => {
    const chat = useChatStore.getState();
    expect(idleClosableIds(chat, G)).toEqual(["idle1", "idle2"]);
  });

  it("可见集合进出都打时间戳，30 分钟内看过的不关", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const before = useChatStore.getState();
    useChatStore.setState({ activeThreadId: "idle1" });
    recordVisibleChange(useChatStore.getState(), before);
    expect(lastVisibleAtOf("idle1")).toBe(1_000_000);
    expect(lastVisibleAtOf("active")).toBe(1_000_000);
    const back = useChatStore.getState();
    useChatStore.setState({ activeThreadId: "active" });
    recordVisibleChange(useChatStore.getState(), back);
    expect(idleClosableIds(useChatStore.getState(), G, 1_000_000 + 60_000)).toEqual(["idle2"]);
    expect(idleClosableIds(useChatStore.getState(), G, 1_000_000 + IDLE_TAB_UNVIEWED_MS)).toEqual([
      "idle1",
      "idle2",
    ]);
  });

  it("关掉后立刻删渲染页，其它标签不动", async () => {
    vi.useFakeTimers();
    expect(closeIdleTabs(G)).toBe(2);
    expect(useChatStore.getState().openTabIds).toEqual(["active", "pinned", "broken", "asking"]);
    await vi.runAllTimersAsync();
    const pages = useChatStore.getState().renderPagesByThread;
    expect(pages.idle1).toBeUndefined();
    expect(pages.idle2).toBeUndefined();
    expect(pages.active).toBeDefined();
    expect(useChatStore.getState().messageLoadStatusByThread.idle1).toBeUndefined();
  });
});
