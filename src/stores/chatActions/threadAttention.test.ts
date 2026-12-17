import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "../streamHandlers/streamEnd";
import type { StreamContext } from "../streamHandlers/streamSegments";
import {
  interruptedPatchOnStreamStart,
  markThreadsSeen,
  withThreadNotice,
} from "./threadAttention";

vi.mock("../streamHandlers/streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-bg";
const TURN = "turn-1";

/** 后台对话（用户正看着另一条）收尾。 */
function endStream(evt: Record<string, unknown>, initial: Partial<ChatState> = {}) {
  const state = {
    segmentsByThread: {
      [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "部分")],
    } as Record<string, ChatSegment[]>,
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    interruptedThreadIds: [],
    activeThreadId: "thread-front",
    errorNoticeByThread: {},
    ...initial,
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  handleStreamEnd(evt, ctx);
  return state;
}

describe("意外中断红点的来源", () => {
  it("error 终止帧（断流 / 宿主合成 / 上游报错）记为中断", () => {
    const state = endStream({ type: "error", code: "UPSTREAM_DISCONNECT", message: "eof" });
    expect(state.interruptedThreadIds).toEqual([TID]);
  });

  it("用户停止（aborted done）不算中断", () => {
    const state = endStream({ type: "done", reason: "aborted" });
    expect(state.interruptedThreadIds).toEqual([]);
  });

  it("正常 done 不算中断", () => {
    const state = endStream({ type: "done" });
    expect(state.interruptedThreadIds).toEqual([]);
    expect(state.completedUnreadThreadIds).toEqual([TID]);
  });

  it("只差记账同步的 error 回答完整，不算中断", () => {
    const state = endStream({ type: "error", code: "USAGE_ACCOUNTING_UNAVAILABLE" });
    expect(state.interruptedThreadIds).toEqual([]);
  });

  it("用户正看着这条对话时不记（与未读同口径）", () => {
    const state = endStream({ type: "error", message: "boom" }, { activeThreadId: TID });
    expect(state.interruptedThreadIds).toEqual([]);
  });
});

describe("意外中断红点的清除", () => {
  it("打开对话：未读与中断一起清", () => {
    const next = markThreadsSeen(
      { completedUnreadThreadIds: ["a", "b"], interruptedThreadIds: ["a", "c"] },
      "a",
    );
    expect(next).toEqual({ completedUnreadThreadIds: ["b"], interruptedThreadIds: ["c"] });
  });

  it("null 与重复 id 不影响", () => {
    expect(
      markThreadsSeen({ completedUnreadThreadIds: ["a"], interruptedThreadIds: ["a"] }, null),
    ).toEqual({ completedUnreadThreadIds: ["a"], interruptedThreadIds: ["a"] });
    expect(withThreadNotice(["a"], "a", false)).toEqual(["a"]);
  });

  it("该对话重新开始一轮流（发送 / 续跑 / 恢复）时清掉，其它对话的红点保留", () => {
    const previous = { streamingByThread: {} };
    const state = {
      streamingByThread: { a: { streamId: "s", turnId: "t" } },
      interruptedThreadIds: ["a", "b"],
    };
    expect(interruptedPatchOnStreamStart(state, previous)).toEqual({ interruptedThreadIds: ["b"] });
  });

  it("流结束或无关变化不改动", () => {
    const running = { a: { streamId: "s", turnId: "t" } };
    expect(
      interruptedPatchOnStreamStart(
        { streamingByThread: {}, interruptedThreadIds: ["a"] },
        { streamingByThread: running },
      ),
    ).toBeNull();
    expect(
      interruptedPatchOnStreamStart(
        { streamingByThread: running, interruptedThreadIds: ["a"] },
        { streamingByThread: running },
      ),
    ).toBeNull();
  });
});
