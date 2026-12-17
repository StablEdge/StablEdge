/**
 * reasoning_content 按迭代回放（抓包 round-0008 idx 10）：被预检拦下的那次迭代没有 tool_start，
 * 轮内 reasoning 是 thinking 原文，回放却成了空串。三种帧序下，回放都必须与轮内逐字节一致。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "./chatState";
import { createSegment } from "./renderTurns";
import { buildHistoryFromSegments } from "./historyBuilder";
import {
  handleStreamEvent,
  createStreamLocalState,
  type StreamContext,
} from "./streamHandlers/index";
import { flushStreamText } from "./streamHandlers/streamTextBuffer";

vi.mock("./chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-f";
const TURN = "turn-assistant-f";
const STREAM = "stream-f";
const ITER_RAN = "stream-f:model-iteration:1";
const ITER_GATED = "stream-f:model-iteration:2";
const ITER_RETRY = "stream-f:model-iteration:3";
const THINKING_RAN = "先找 README。";
const THINKING_GATED = "Searching for README in subdirectories\n\n换个路径读。";
const SIGNATURE = "sig-gated";

type Frame = Record<string, unknown>;

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")] },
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

function thinking(content: string, iteration: string): Frame {
  return { type: "thinking", content, model_iteration_id: iteration };
}

function blocks(text: string, signature: string, iteration: string): Frame {
  return {
    type: "thinking_blocks",
    blocks: [{ type: "thinking", thinking: text, signature }],
    model_iteration_id: iteration,
  };
}

function delta(callId: string, args: string, iteration: string): Frame {
  return {
    type: "tool_delta",
    name: "text_file",
    args,
    id: callId,
    call_id: callId,
    index: 0,
    model_iteration_id: iteration,
  };
}

function result(callId: string, output: string, iteration: string): Frame {
  return {
    type: "tool_result",
    tool: "text_file",
    call_id: callId,
    output,
    model_iteration_id: iteration,
  };
}

/** 第一次迭代正常执行；第二次被预检拦下（只有 delta 与回执）；第三次重试。 */
function ranIteration(): Frame[] {
  return [
    thinking(THINKING_RAN, ITER_RAN),
    delta("call-ran", '{"action":"read","path":"README.md"}', ITER_RAN),
    blocks(THINKING_RAN, "sig-ran", ITER_RAN),
    {
      type: "tool_start",
      tool: "text_file",
      call_id: "call-ran",
      input: "{}",
      model_iteration_id: ITER_RAN,
    },
    result("call-ran", "Error reading README.md: file not found", ITER_RAN),
  ];
}

function retryIteration(): Frame[] {
  return [
    delta("call-retry", '{"action":"read","path":"a/README.md"}', ITER_RETRY),
    {
      type: "tool_start",
      tool: "text_file",
      call_id: "call-retry",
      input: "{}",
      model_iteration_id: ITER_RETRY,
    },
    result("call-retry", "1|# StablEdge Desktop", ITER_RETRY),
  ];
}

const GATED_ARGS = '{"action":"read","path":"a/README.md"}';
const RECEIPT = "PROJECT_INSTRUCTIONS_REFRESH_REQUIRED: 当前批次未执行。";

const SCENARIOS: Record<string, Frame[]> = {
  "拦截迭代只有 delta 与回执、没有 tool_start": [
    thinking(THINKING_GATED, ITER_GATED),
    delta("call-gated", GATED_ARGS, ITER_GATED),
    blocks(THINKING_GATED, SIGNATURE, ITER_GATED),
    result("call-gated", RECEIPT, ITER_GATED),
  ],
  "thinking 段排在 tool_call 段之后": [
    delta("call-gated", GATED_ARGS, ITER_GATED),
    thinking(THINKING_GATED.slice(0, 10), ITER_GATED),
    thinking(THINKING_GATED.slice(10), ITER_GATED),
    blocks(THINKING_GATED, SIGNATURE, ITER_GATED),
    result("call-gated", RECEIPT, ITER_GATED),
  ],
  "thinking 增量全在未执行回执之后才到": [
    delta("call-gated", GATED_ARGS, ITER_GATED),
    result("call-gated", RECEIPT, ITER_GATED),
    thinking(THINKING_GATED, ITER_GATED),
    blocks(THINKING_GATED, SIGNATURE, ITER_GATED),
  ],
  "thinking 帧全部丢失，只剩签名思考块": [
    delta("call-gated", GATED_ARGS, ITER_GATED),
    blocks(THINKING_GATED, SIGNATURE, ITER_GATED),
    result("call-gated", RECEIPT, ITER_GATED),
  ],
};

function replay(gated: Frame[]) {
  const { state, ctx, local } = createCtx();
  for (const frame of [...ranIteration(), ...gated, ...retryIteration()]) {
    handleStreamEvent(frame, ctx, local);
  }
  flushStreamText(TID);
  return buildHistoryFromSegments(state.segmentsByThread[TID]);
}

describe("reasoning_content 按迭代回放", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  for (const [name, gated] of Object.entries(SCENARIOS)) {
    it(name, () => {
      const history = replay(gated);
      const calls = history.filter((entry) => entry.tool_calls?.length);
      expect(calls.map((entry) => entry.tool_calls?.[0].id)).toEqual([
        "call-ran",
        "call-gated",
        "call-retry",
      ]);
      expect(calls.map((entry) => entry.additional_kwargs?.reasoning_content)).toEqual([
        THINKING_RAN,
        THINKING_GATED,
        "",
      ]);
      expect(calls[1].additional_kwargs?.thinking_blocks).toEqual([
        { type: "thinking", thinking: THINKING_GATED, signature: SIGNATURE },
      ]);
      expect(
        history.filter((entry) => entry.type === "tool").map((entry) => entry.content),
      ).toEqual(["Error reading README.md: file not found", RECEIPT, "1|# StablEdge Desktop"]);
    });
  }

  it("空 thinking 带签名的思考块不凭空造出 reasoning", () => {
    const history = replay([
      delta("call-gated", GATED_ARGS, ITER_GATED),
      blocks("", SIGNATURE, ITER_GATED),
      result("call-gated", RECEIPT, ITER_GATED),
    ]);
    const gatedCall = history.find((entry) => entry.tool_calls?.[0].id === "call-gated");
    expect(gatedCall?.additional_kwargs).toEqual({
      thinking_blocks: [{ type: "thinking", thinking: "", signature: SIGNATURE }],
    });
  });
});
