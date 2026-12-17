/**
 * redacted_thinking / 仅签名 thinking 块：解析判定、流式落库 → 历史回放逐字节一致、渲染投影。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../stores/chatState";
import { buildRenderTurns, createSegment } from "../../stores/renderTurns";
import { buildHistoryFromSegments } from "../../stores/historyBuilder";
import {
  createStreamLocalState,
  handleStreamEvent,
  type StreamContext,
} from "../../stores/streamHandlers/index";
import { flushStreamText } from "../../stores/streamHandlers/streamTextBuffer";
import {
  hasRedactedThinking,
  parseThinkingBlocks,
  REDACTED_THINKING_BLOCK_TYPE,
  THINKING_BLOCK_TYPE,
  THINKING_BLOCKS_SEG_TYPE,
  THINKING_REDACTED_PART_TYPE,
  thinkingTextFromBlocks,
} from "./thinkingBlocks";

vi.mock("../../stores/chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-redacted";
const TURN = "turn-assistant-redacted";
const STREAM = "stream-redacted";
const ITERATION = "stream-redacted:model-iteration:1";
// base64 填充、斜杠、加号、转义敏感字符与非 ASCII：验证 data / signature 逐字节不变。
const DATA = `EmwKAhgBEgy3va3pzix/LafPsn4aDFIT2Xlxh0L5L8rLVyIw+/=\\"ü${"A".repeat(4096)}`;
const SIGNATURE = `ErUBCkYIBhgCIkB0c2lnbmF0dXJl/+=${"B".repeat(512)}`;

const REDACTED = { type: REDACTED_THINKING_BLOCK_TYPE, data: DATA, signature: SIGNATURE };
const REDACTED_NO_SIGNATURE = { type: REDACTED_THINKING_BLOCK_TYPE, data: DATA };
const SIGNATURE_ONLY_EMPTY = { type: THINKING_BLOCK_TYPE, thinking: "", signature: SIGNATURE };
const SIGNATURE_ONLY_MISSING = { type: THINKING_BLOCK_TYPE, signature: SIGNATURE };

describe("thinkingBlocks 判定", () => {
  it("wire 字面量", () => {
    expect(REDACTED_THINKING_BLOCK_TYPE).toBe("redacted_thinking");
    expect(THINKING_BLOCK_TYPE).toBe("thinking");
    expect(THINKING_BLOCKS_SEG_TYPE).toBe("thinking_blocks");
  });

  it("隐藏块与仅签名块不贡献任何思考文字", () => {
    expect(
      thinkingTextFromBlocks([
        REDACTED,
        REDACTED_NO_SIGNATURE,
        SIGNATURE_ONLY_EMPTY,
        SIGNATURE_ONLY_MISSING,
      ]),
    ).toBe("");
    expect(
      thinkingTextFromBlocks([SIGNATURE_ONLY_MISSING, { ...SIGNATURE_ONLY_EMPTY, thinking: "x" }]),
    ).toBe("x");
  });

  it("识别隐藏块；仅签名块不算", () => {
    expect(hasRedactedThinking([SIGNATURE_ONLY_EMPTY, REDACTED_NO_SIGNATURE])).toBe(true);
    expect(hasRedactedThinking([SIGNATURE_ONLY_EMPTY, SIGNATURE_ONLY_MISSING])).toBe(false);
    expect(hasRedactedThinking(undefined)).toBe(false);
    expect(hasRedactedThinking([null, "redacted_thinking", [REDACTED]])).toBe(false);
  });

  it("解析坏数据当没有", () => {
    expect(parseThinkingBlocks("")).toBeUndefined();
    expect(parseThinkingBlocks("{")).toBeUndefined();
    expect(parseThinkingBlocks("[]")).toBeUndefined();
    expect(parseThinkingBlocks(JSON.stringify([REDACTED]))).toEqual([REDACTED]);
  });
});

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

function runTurn(blocks: unknown[]) {
  const { state, ctx, local } = createCtx();
  const frames = [
    { type: "token", content: "answer", model_iteration_id: ITERATION },
    { type: "thinking_blocks", blocks, model_iteration_id: ITERATION },
  ];
  for (const frame of frames) handleStreamEvent(frame, ctx, local);
  flushStreamText(TID);
  return state.segmentsByThread[TID];
}

describe("流式落库 → 历史回放", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("redacted_thinking 与仅签名块原样回挂，data / signature 逐字节一致", () => {
    const blocks = [REDACTED, REDACTED_NO_SIGNATURE, SIGNATURE_ONLY_EMPTY, SIGNATURE_ONLY_MISSING];
    const segments = runTurn(structuredClone(blocks));
    const stored = segments.find((segment) => segment.segType === THINKING_BLOCKS_SEG_TYPE);
    expect(stored?.content).toBe(JSON.stringify(blocks));

    const history = buildHistoryFromSegments(segments);
    const assistant = history.filter((entry) => entry.role === "assistant");
    expect(assistant).toHaveLength(1);
    expect(assistant[0].content).toBe("answer");
    const replayed = assistant[0].additional_kwargs?.thinking_blocks;
    expect(JSON.stringify(replayed)).toBe(JSON.stringify(blocks));
    // 仅签名块不得造出 reasoning，也不得被补出 thinking 字段。
    expect(assistant[0].additional_kwargs?.reasoning_content).toBeUndefined();
    expect((replayed as Record<string, unknown>[])[3]).not.toHaveProperty("thinking");
  });
});

describe("渲染投影", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("含隐藏块时生成「思考已隐藏」占位 part", () => {
    const [turn] = buildRenderTurns(runTurn([REDACTED, SIGNATURE_ONLY_EMPTY]));
    expect(turn.parts.map((part) => part.type)).toEqual(["output", THINKING_REDACTED_PART_TYPE]);
  });

  it("只有仅签名块时不生成任何思考 part", () => {
    const [turn] = buildRenderTurns(runTurn([SIGNATURE_ONLY_EMPTY, SIGNATURE_ONLY_MISSING]));
    expect(turn.parts.map((part) => part.type)).toEqual(["output"]);
    expect(turn.thinking).toBeUndefined();
  });

  it("坏 JSON 的块段不报错、不出 part", () => {
    const segments = [
      createSegment(TID, TURN, 1, "assistant", "assistant_final", "answer"),
      createSegment(TID, TURN, 2, "assistant", THINKING_BLOCKS_SEG_TYPE, "{not json"),
    ];
    const [turn] = buildRenderTurns(segments);
    expect(turn.parts.map((part) => part.type)).toEqual(["output"]);
  });
});
