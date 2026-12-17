/**
 * 本轮没跑完（done.reason=aborted，或 error 终止帧，含看门狗合成帧）时，只给本轮还没有 tool_result
 * 的 tool_call 段打取消标记；正常结束不打。确认卡 / 提问的原有失效逻辑不受影响。
 * 残留的 running 压缩过程段无论哪种结束都转中断态。
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import type { StreamContext } from "./streamSegments";
import { TOOL_CALL_CANCELLED_META } from "../../features/chat/tool-output/cancelledHints";
import { COMPACT_INTERRUPTED_META } from "../interruptedTurnConstants";

vi.mock("./streamNotifications", () => ({ notifyStreamCompleted: vi.fn() }));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-1";
const TURN = "turn-assistant-1";
const OTHER_TURN = "turn-assistant-0";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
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
  return { state, ctx };
}

function fixture(): ChatSegment[] {
  return [
    createSegment(TID, OTHER_TURN, 1, "assistant", "tool_call", "{}", {
      id: "old-call",
      toolCallId: "c0",
      toolName: "cli_install",
    }),
    createSegment(TID, TURN, 2, "assistant", "tool_call", "{}", {
      id: "done-call",
      toolCallId: "c1",
      toolName: "terminal",
    }),
    createSegment(TID, TURN, 3, "assistant", "tool_result", "ok", {
      id: "done-result",
      toolCallId: "c1",
      toolName: "terminal",
    }),
    createSegment(TID, TURN, 4, "assistant", "tool_call", "{}", {
      id: "open-call",
      toolCallId: "c2",
      toolName: "cli_install",
    }),
    createSegment(TID, TURN, 5, "assistant", "tool_permission", "", {
      id: "perm",
      metadata: { status: "pending" },
    }),
  ];
}

function cancelledIds(state: ChatState): string[] {
  return state.segmentsByThread[TID].filter(
    (s) => s.metadata?.[TOOL_CALL_CANCELLED_META] === true,
  ).map((s) => s.id);
}

describe("用户中止时标记被打断的工具调用", () => {
  it("aborted：只标本轮没有 tool_result 的 tool_call，确认卡照旧置为 expired", () => {
    const { state, ctx } = createCtx(fixture());
    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);
    expect(cancelledIds(state)).toEqual(["open-call"]);
    const perm = state.segmentsByThread[TID].find((s) => s.id === "perm");
    expect(perm?.metadata?.status).toBe("expired");
  });

  // 语义调整：原先 error 不打标，工具卡只靠渲染侧 turnEnded 显示「已中断」，下一轮历史却只能配
  // 「结果未记录」。出错断开同样意味着工具结果再也回不来，与用户停止一样打取消标记。
  it("error（含断流合成帧）与 aborted 一样只标本轮没有结果的调用", () => {
    const { state, ctx } = createCtx(fixture());
    handleStreamEnd({ type: "error", message: "boom" }, ctx);
    expect(cancelledIds(state)).toEqual(["open-call"]);
  });

  it("正常 done 不打标", () => {
    const { state, ctx } = createCtx(fixture());
    handleStreamEnd({ type: "done" }, ctx);
    expect(cancelledIds(state)).toEqual([]);
  });
});

describe("流结束时收尾残留的压缩过程段", () => {
  function withRunningCompact(): ChatSegment[] {
    return [
      ...fixture(),
      createSegment(TID, OTHER_TURN, 6, "assistant", "compact_status", "", {
        id: "old-compact",
        metadata: { status: "running" },
      }),
      createSegment(TID, `${TURN}-run-1`, 7, "assistant", "compact_status", "", {
        id: "compact",
        metadata: { status: "running", tokensBefore: 10 },
      }),
    ];
  }

  it("done / error / aborted 都把本轮（含续答回合）的 running 压缩段转为中断态，其它轮不动", () => {
    for (const evt of [
      { type: "done" },
      { type: "error", message: "boom" },
      { type: "done", reason: "aborted" },
    ]) {
      const { state, ctx } = createCtx(withRunningCompact());
      handleStreamEnd(evt, ctx);
      const segs = state.segmentsByThread[TID];
      const compact = segs.find((s) => s.id === "compact");
      expect(compact?.metadata).toMatchObject({
        status: "failed",
        [COMPACT_INTERRUPTED_META]: true,
        tokensBefore: 10,
      });
      expect(typeof compact?.metadata?.endedAt).toBe("number");
      expect(segs.find((s) => s.id === "old-compact")?.metadata?.status).toBe("running");
    }
  });

  it("已失败的压缩段保持原状，不被改成中断", () => {
    const failed = createSegment(TID, TURN, 6, "assistant", "compact_status", "", {
      id: "failed-compact",
      metadata: { status: "failed", reason: "ReadTimeout" },
    });
    const { state, ctx } = createCtx([...fixture(), failed]);
    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);
    const seg = state.segmentsByThread[TID].find((s) => s.id === "failed-compact");
    expect(seg?.metadata?.reason).toBe("ReadTimeout");
    expect(seg?.metadata?.[COMPACT_INTERRUPTED_META]).toBeUndefined();
  });
});
