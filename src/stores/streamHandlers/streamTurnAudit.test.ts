// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { STORAGE_KEY } from "../../platform/storage";
import { logger } from "../../platform/log";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText } from "./streamTextBuffer";
import {
  STREAM_TURN_AUDIT_PREFIX,
  auditStreamTurn,
  flushStreamTurnAudit,
  noteAuditFrame,
  resetStreamTurnAudit,
  summarizeTurnSegments,
} from "./streamTurnAudit";

vi.mock("../chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// 审计的 render 行会动态 import 折叠计划；冷缓存下首次转译它要十几秒，全量并发时会撑爆用例超时。
// 在收集阶段预热一次，用例里只剩模块缓存命中。超时值不变。
await import("../../features/chat/turn-fold/foldPlan");

const TID = "thread-audit-0123456789abcdef";
const TURN = "turn-assistant-audit";
const STREAM = "stream-audit-0123456789abcdef";

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")] },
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

const auditLines = () =>
  vi
    .mocked(logger.warn)
    .mock.calls.map((call) => String(call[0]))
    .filter((line) => line.startsWith(STREAM_TURN_AUDIT_PREFIX));

describe("STREAM_TURN_AUDIT", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStreamTurnAudit();
    flushStreamText(TID);
  });
  afterEach(() => localStorage.removeItem(STORAGE_KEY.DEV_STREAM_TURN_AUDIT));

  it("is silent by default", () => {
    const { ctx, local } = createCtx();
    handleStreamEvent({ type: "thinking", content: "想" }, ctx, local);
    handleStreamEvent({ type: "done" }, ctx, local);
    expect(auditLines()).toEqual([]);
  });

  it("logs before/after stats, render projection and frame counts when enabled", async () => {
    localStorage.setItem(STORAGE_KEY.DEV_STREAM_TURN_AUDIT, "1");
    const { ctx, local } = createCtx();
    handleStreamEvent({ type: "thinking", content: "想一下" }, ctx, local);
    handleStreamEvent(
      { type: "tool_start", tool_call_id: "c1", name: "text_file", input: "{}" },
      ctx,
      local,
    );
    handleStreamEvent({ type: "tool_result", tool_call_id: "c1", output: "ok" }, ctx, local);
    handleStreamEvent({ type: "token", content: "结论" }, ctx, local);
    handleStreamEvent({ type: "done" }, ctx, local);

    // render 行在动态 import 折叠计划之后才写，显式等在途投影完成，不靠 waitFor 轮询。
    await flushStreamTurnAudit();
    expect(auditLines()).toHaveLength(3);
    const [before, after, render] = auditLines();
    expect(before).toContain(" before ");
    expect(after).toContain(" after ");
    expect(before).toContain("tool_calls=1");
    expect(after).toContain("tool_calls=1");
    expect(after).toContain("thinking=1");
    expect(render).toContain("foldToolCount=1");
    expect(render).toContain('"done":1');
    expect(render).toContain('"tool_start":1');
    // id 只记前缀，不整串落盘。
    expect(render).not.toContain(TID);
    expect(render).not.toContain(STREAM);
  });

  it("summarizeTurnSegments counts only the given turn", () => {
    const segs = [
      createSegment(TID, TURN, 1, "assistant", "thinking", "a"),
      createSegment(TID, TURN, 2, "assistant", "tool_call", "{}"),
      createSegment(TID, "other", 3, "assistant", "tool_call", "{}"),
    ];
    expect(summarizeTurnSegments(segs, TURN)).toMatchObject({
      segments: 2,
      toolCalls: 1,
      thinking: 1,
    });
  });

  it("auditStreamTurn is a no-op for untracked streams", async () => {
    const { ctx } = createCtx();
    noteAuditFrame("disabled-stream", "token");
    await auditStreamTurn("after", ctx, "disabled-stream");
    expect(auditLines()).toEqual([]);
  });
});
