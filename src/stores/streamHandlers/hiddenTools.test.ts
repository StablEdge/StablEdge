/**
 * 隐藏工具的三条约束，一次锁住：落库、不渲染、进历史。
 *
 * 实测故障（2026-08-16）：`artifact_report` 的 tool_* 帧当时根本不外发，前端无从
 * 落库。下一轮用持久化段落重建历史时，运行态里的那一对 call/result 凭空消失——
 * 不是某条内容不同，而是其后每一条消息都错位。历史前缀一变，sidecar 守卫就轮转
 * cache epoch，整段 prompt cache 每轮作废重建（上游成本实测涨约 5 倍）。
 *
 * 所以帧要发、要落库，只是不渲染；三者缺一，故障就会以另一种形态回来。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { buildRenderTurns, createSegment } from "../renderTurns";
import { buildHistoryFromSegments } from "../historyBuilder";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText } from "./streamTextBuffer";

vi.mock("../chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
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

/** 跑一轮：模型说话 → 调隐藏工具 → 收到结果。 */
function runHiddenToolTurn() {
  const { state, ctx, local } = createCtx();
  handleStreamEvent({ type: "token", content: "报告写好了" }, ctx, local);
  handleStreamEvent(
    {
      type: "tool_start",
      tool: "artifact_report",
      call_id: "call-art",
      input: '{"path":"a.html","title":"报告"}',
      hidden: true,
    },
    ctx,
    local,
  );
  handleStreamEvent(
    {
      type: "tool_result",
      tool: "artifact_report",
      call_id: "call-art",
      output: "产出物已登记",
      hidden: true,
    },
    ctx,
    local,
  );
  flushStreamText(TID);
  return state.segmentsByThread[TID];
}

describe("隐藏工具", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("落库，并带上 hidden 标记", () => {
    const segments = runHiddenToolTurn();
    const call = segments.find((s) => s.segType === "tool_call");
    const result = segments.find((s) => s.segType === "tool_result");

    expect(call?.toolName).toBe("artifact_report");
    expect(call?.content).toBe('{"path":"a.html","title":"报告"}');
    expect(call?.metadata?.hidden).toBe(true);
    expect(result?.content).toBe("产出物已登记");
    expect(result?.metadata?.hidden).toBe(true);
  });

  it("不渲染成通用工具卡片", () => {
    const turns = buildRenderTurns(runHiddenToolTurn());
    expect(turns.flatMap((t) => t.toolCalls)).toHaveLength(0);
  });

  it("重建历史时原样回挂，与运行态的消息序列对齐", () => {
    const history = buildHistoryFromSegments(runHiddenToolTurn());
    const call = history.find((e) => e.tool_calls?.length);

    expect(call?.tool_calls?.[0]).toMatchObject({
      id: "call-art",
      name: "artifact_report",
      args: {},
      wire_args: '{"path":"a.html","title":"报告"}',
    });
    expect(history.find((e) => e.type === "tool")?.content).toBe("产出物已登记");
  });

  it("隐藏工具夹在并行批次中间：回放的 tool_calls 保持模型顺序", () => {
    const { state, ctx, local } = createCtx();
    const iteration = "stream-1:model-iteration:1";
    const delta = (index: number, id: string, name: string, args: string, hidden?: boolean) =>
      handleStreamEvent(
        {
          type: "tool_delta",
          name,
          args,
          id,
          call_id: id,
          index,
          model_iteration_id: iteration,
          ...(hidden ? { hidden: true } : {}),
        },
        ctx,
        local,
      );
    delta(0, "call-a", "shell", '{"command":"ls"}');
    delta(1, "call-ask", "ask_user", "", true);
    delta(2, "call-c", "shell", '{"command":"pwd"}');
    // 执行顺序与模型顺序不同：隐藏工具最后才 start。
    for (const [id, tool, input, hidden] of [
      ["call-a", "shell", '{"command":"ls"}', false],
      ["call-c", "shell", '{"command":"pwd"}', false],
      ["call-ask", "ask_user", '{"question":"继续？"}', true],
    ] as const) {
      const frame = {
        tool,
        call_id: id,
        model_iteration_id: iteration,
        ...(hidden ? { hidden } : {}),
      };
      handleStreamEvent({ type: "tool_start", input, ...frame }, ctx, local);
      handleStreamEvent({ type: "tool_result", output: `${id}-out`, ...frame }, ctx, local);
    }
    flushStreamText(TID);

    const segments = state.segmentsByThread[TID];
    const history = buildHistoryFromSegments(segments);
    const call = history.find((e) => e.tool_calls?.length);
    expect(call?.tool_calls?.map((c) => c.id)).toEqual(["call-a", "call-ask", "call-c"]);
    expect(call?.tool_calls?.[1].wire_args).toBe('{"question":"继续？"}');
    expect(history.filter((e) => e.type === "tool").map((e) => e.tool_call_id)).toEqual([
      "call-a",
      "call-ask",
      "call-c",
    ]);
    expect(buildRenderTurns(segments).flatMap((t) => t.toolCalls)).toHaveLength(2);
  });

  it("普通工具照常渲染——隐藏是个别待遇，不是默认", () => {
    const { state, ctx, local } = createCtx();
    handleStreamEvent(
      { type: "tool_start", tool: "shell", call_id: "call-sh", input: '{"command":"ls"}' },
      ctx,
      local,
    );
    flushStreamText(TID);

    const segments = state.segmentsByThread[TID];
    expect(segments.find((s) => s.segType === "tool_call")?.metadata?.hidden).toBeUndefined();
    expect(buildRenderTurns(segments).flatMap((t) => t.toolCalls)).toHaveLength(1);
  });
});
