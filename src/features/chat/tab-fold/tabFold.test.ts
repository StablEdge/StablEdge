// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../../../platform/storage";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { createSegment } from "../../../stores/renderTurns";
import { useBackgroundSubagentStore } from "../../background-subagents/backgroundSubagentStore";
import { useTerminalStore } from "../../../stores/terminalStore";
import { foldTabs, installTabFoldSync, restoreFolded } from "./tabFoldActions";
import { FOLD_BLOCK_REASON, foldBlockReason, idleFoldableIds } from "./tabFoldRules";
import { useTabFoldStore } from "./tabFoldStore";

vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["active", "idle1", "idle2", "running", "asking", "unread"];

function seed() {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, workspaceUuid: null })),
    subagentTabs: {
      sub: { parentThreadId: "active", title: "sub", workspaceUuid: null },
    } as never,
    openTabIds: [...IDS, "sub"],
    activeThreadId: "active",
    ...initialChatGroups(),
    streamingByThread: { running: { turnId: "t" } } as never,
    modeTransitioningByThread: {},
    completedUnreadThreadIds: ["unread"],
    segmentsByThread: {
      asking: [
        createSegment("asking", "turn-a", 1, "assistant", "ask_question", "", {
          metadata: { questionId: "q1" },
        }),
      ],
    },
    renderPagesByThread: Object.fromEntries(
      IDS.map((id) => [id, { segments: [], hasMoreBefore: false } as never]),
    ),
    messageLoadStatusByThread: Object.fromEntries(IDS.map((id) => [id, "loaded" as const])),
  });
}

let uninstall: () => void = () => undefined;

beforeEach(() => {
  localStorage.clear();
  useTabFoldStore.setState({ foldedIds: [] });
  useBackgroundSubagentStore.setState({ byThread: {} });
  useTerminalStore.setState({ sessions: [] });
  seed();
});

afterEach(() => uninstall());

describe("对话标签收起规则", () => {
  it("只收没在忙、不需要用户看的普通对话", () => {
    const chat = useChatStore.getState();
    expect(idleFoldableIds(chat, G)).toEqual(["idle1", "idle2"]);
    expect(foldBlockReason(chat, G, "active")).toBe(FOLD_BLOCK_REASON.ACTIVE);
    expect(foldBlockReason(chat, G, "running")).toBe(FOLD_BLOCK_REASON.RUNNING);
    expect(foldBlockReason(chat, G, "asking")).toBe(FOLD_BLOCK_REASON.INTERVENTION);
    expect(foldBlockReason(chat, G, "unread")).toBe(FOLD_BLOCK_REASON.UNREAD);
    expect(foldBlockReason(chat, G, "sub")).toBe(FOLD_BLOCK_REASON.BACKGROUND);
  });

  it("收起只移出标签栏，不动当前对话，并按账号落盘", () => {
    foldTabs(G, ["idle1", "idle2", "running"]);
    const chat = useChatStore.getState();
    expect(chat.openTabIds).toEqual(["active", "running", "asking", "unread", "sub"]);
    expect(chat.activeThreadId).toBe("active");
    expect(useTabFoldStore.getState().foldedIds).toEqual(["idle1", "idle2"]);
    const stored = JSON.parse(localStorage.getItem(PERSIST_KEY.CONVERSATION_TAB_FOLD_V1) ?? "{}");
    expect(stored.state.foldedIds).toEqual(["idle1", "idle2"]);
  });

  it("本轮已答完但后台子代理 / 终端还在跑的对话不收", () => {
    const job = (worker_id: string, kind?: string) => ({
      worker_id,
      kind,
      name: worker_id,
      title: worker_id,
      status: "running",
      started_at_ms: 1,
    });
    useBackgroundSubagentStore.setState({
      byThread: {
        idle1: { running: [job("w1")], undelivered: 0 },
        idle2: { running: [job("w2", "terminal")], undelivered: 0 },
      },
    });
    const chat = useChatStore.getState();
    expect(foldBlockReason(chat, G, "idle1")).toBe(FOLD_BLOCK_REASON.BACKGROUND_SUBAGENT);
    expect(foldBlockReason(chat, G, "idle2")).toBe(FOLD_BLOCK_REASON.BACKGROUND_TERMINAL);
    expect(idleFoldableIds(chat, G)).toEqual([]);
    foldTabs(G, ["idle1", "idle2"]);
    expect(useTabFoldStore.getState().foldedIds).toEqual([]);

    // 子代理结果待送回、Agent 常驻终端还活着，同样不收。
    useBackgroundSubagentStore.setState({ byThread: { idle1: { running: [], undelivered: 1 } } });
    useTerminalStore.setState({
      sessions: [{ shell_id: "s1", owner: "agent", thread_id: "idle2", status: "running" }],
    } as never);
    expect(foldBlockReason(chat, G, "idle1")).toBe(FOLD_BLOCK_REASON.BACKGROUND_SUBAGENT);
    expect(foldBlockReason(chat, G, "idle2")).toBe(FOLD_BLOCK_REASON.BACKGROUND_TERMINAL);

    // 用户自己开的终端、已退出的 Agent 终端不算。
    useBackgroundSubagentStore.setState({ byThread: {} });
    useTerminalStore.setState({
      sessions: [
        { shell_id: "s2", owner: "user", thread_id: "idle2", status: "running" },
        { shell_id: "s3", owner: "agent", thread_id: "idle1", status: "exited" },
      ],
    } as never);
    expect(idleFoldableIds(chat, G)).toEqual(["idle1", "idle2"]);
  });

  it("父对话的子代理标签还在跑时不收父对话", () => {
    useChatStore.setState((s) => ({
      subagentTabs: {
        ...s.subagentTabs,
        sub2: { threadId: "sub2", parentThreadId: "idle1", phase: "running", title: "s" },
      } as never,
    }));
    expect(foldBlockReason(useChatStore.getState(), G, "idle1")).toBe(
      FOLD_BLOCK_REASON.BACKGROUND_SUBAGENT,
    );
  });

  it("恢复：可只放回标签栏，也可同时切过去", () => {
    foldTabs(G, ["idle1", "idle2"]);
    restoreFolded(G, ["idle1"]);
    expect(useChatStore.getState().openTabIds).toContain("idle1");
    expect(useChatStore.getState().activeThreadId).toBe("active");

    restoreFolded(G, ["idle2"], { activate: true });
    expect(useChatStore.getState().activeThreadId).toBe("idle2");
    expect(useTabFoldStore.getState().foldedIds).toEqual([]);
  });
});

describe("收纳与对话状态对账", () => {
  beforeEach(() => {
    uninstall = installTabFoldSync();
    foldTabs(G, ["idle1", "idle2"]);
  });

  it("收起的对话开始新任务时自动回到标签栏，不抢当前对话", () => {
    useChatStore.setState((s) => ({
      streamingByThread: { ...s.streamingByThread, idle1: { turnId: "t2" } as never },
    }));
    expect(useTabFoldStore.getState().foldedIds).toEqual(["idle2"]);
    expect(useChatStore.getState().openTabIds).toContain("idle1");
    expect(useChatStore.getState().activeThreadId).toBe("active");
  });

  it("从侧边栏再次打开即移出收纳", () => {
    useChatStore.getState().switchThread("idle2");
    expect(useTabFoldStore.getState().foldedIds).toEqual(["idle1"]);
  });

  it("对话被删除后移出收纳；对话列表还没读完时不清", () => {
    useChatStore.setState({ _loaded: false, threads: [] });
    expect(useTabFoldStore.getState().foldedIds).toEqual(["idle1", "idle2"]);
    useChatStore.setState((s) => ({
      _loaded: true,
      threads: IDS.filter((id) => id !== "idle1").map((id) => ({
        id,
        title: id,
        createdAt: 1,
        updatedAt: 1,
      })),
      openTabIds: s.openTabIds,
    }));
    expect(useTabFoldStore.getState().foldedIds).toEqual(["idle2"]);
  });
});
