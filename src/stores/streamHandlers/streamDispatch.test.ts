/**
 * 帧分发的韧性：任何一帧、任何一步出错，都不能让整条流失联。
 *
 * 实测故障（2026-08-16）：一个工具返回 504 之后，前端从那一帧起丢掉了 sidecar
 * 后续发出的全部事件——包括终止帧。两端后台早已跑完，界面却永远转圈，停止按钮
 * 也没用（没有可取消的流了）。成因是分发入口里有几步跑在 try 之外，而事件回调
 * 不在 React render 周期内，抛出去没有任何人接；更要命的是它是持续性的：下一帧
 * 还会在同一行再抛。
 *
 * 所以这里锁的不是某个 handler 的正确性，而是两条底线：
 * 1. 任何一步抛错，后续帧照常处理；
 * 2. 终止帧无论前面出什么事都必须走到 `handleStreamEnd`，把线程放出 streaming 态。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText } from "./streamTextBuffer";
import { scheduleStreamingSave } from "../chatPersistence";
import { useProjectInstructionNoticeStore } from "../../features/chat/projectInstructionNotice";

vi.mock("../chatPersistence", () => ({
  scheduleStreamingSave: vi.fn(),
}));

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-1";
const TURN = "turn-assistant-1";
const STREAM = "stream-1";

function createCtx() {
  const state = {
    segmentsByThread: {
      [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")],
    },
    activeThreadId: TID,
    streamingByThread: { [TID]: { streamId: STREAM, turnId: TURN } },
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
    isStreaming: true,
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    streamId: STREAM,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx, local: createStreamLocalState() };
}

describe("帧分发的韧性", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("落盘抛错不影响后续帧被处理", () => {
    const { state, ctx, local } = createCtx();
    vi.mocked(scheduleStreamingSave).mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });

    handleStreamEvent({ type: "tool_start", name: "browser", input: "{}" }, ctx, local);
    handleStreamEvent({ type: "token", content: "工具挂了，我换个办法" }, ctx, local);
    handleStreamEvent({ type: "tool_start", name: "shell", input: "{}" }, ctx, local);

    const segs = state.segmentsByThread[TID];
    expect(segs.filter((s) => s.segType === "tool_call")).toHaveLength(2);
    expect(segs.some((s) => s.content === "工具挂了，我换个办法")).toBe(true);
  });

  it("前面的步骤抛错，done 仍然把线程放出 streaming 态", () => {
    const { state, ctx, local } = createCtx();
    vi.mocked(scheduleStreamingSave).mockImplementation(() => {
      throw new Error("落盘一直失败");
    });

    handleStreamEvent({ type: "tool_start", name: "browser", input: "{}" }, ctx, local);
    handleStreamEvent({ type: "done" }, ctx, local);

    expect(state.streamingByThread[TID]).toBeUndefined();
    expect(state.isStreaming).toBe(false);
  });

  it("handler 抛错只丢这一帧，终止帧照样收尾", () => {
    const { state, ctx, local } = createCtx();
    // 畸形 payload：工具帧缺 name/input，handler 内部取值会炸。
    handleStreamEvent({ type: "tool_result" }, ctx, local);
    handleStreamEvent({ type: "error", message: "上游断开" }, ctx, local);

    expect(state.streamingByThread[TID]).toBeUndefined();
    expect(state.segmentsByThread[TID].some((s) => s.content.includes("上游断开"))).toBe(false);
    expect(state.errorNoticeByThread[TID].decision.textKey).toBe("errors.codes.unknown");
  });
});

describe("project_instructions_skipped", () => {
  it("登记到本对话的规则提示，正常结束后仍保留", () => {
    const { ctx, local } = createCtx();
    handleStreamEvent(
      { type: "project_instructions_skipped", reason: "chain_too_large", detail: "too big" },
      ctx,
      local,
    );
    handleStreamEvent({ type: "done" }, ctx, local);

    expect(useProjectInstructionNoticeStore.getState().byThread[TID]).toEqual([
      { reason: "chain_too_large", detail: "too big" },
    ]);
  });
});
