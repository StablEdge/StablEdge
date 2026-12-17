/**
 * 工具调用按模型原样回放（wire_name / wire_args）。
 *
 * sidecar 执行前改写的调用（延迟调用解包、input 展开、旧工具名、插件脱敏）只用于卡片；发给 sidecar 的
 * 历史带模型原样发出的参数原串，`args` 置空，避免 `JSON.parse` 改写数字与键序。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "./chatState";
import type { HistoryEntry } from "../entities/chat/types";
import { createSegment } from "./renderTurns";
import { buildHistoryFromSegments } from "./historyBuilder";
import { estimateHistoryChars } from "./historyTrim";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./streamHandlers";
import { flushStreamText } from "./streamHandlers/streamTextBuffer";

vi.mock("./chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-wire";
const TURN = "turn-wire";
const ITER = "stream-wire:model-iteration:1";
/** 三种 JSON.parse 有损的情形：浮点 30.0、超过 2^53 的整数、整数键被提前。 */
const LOSSY_ARGS = '{"b": 1, "10": "x", "ratio": 30.0, "big": 9007199254740993}';

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")] },
    activeThreadId: TID,
    streamingByThread: { [TID]: { streamId: "stream-wire", turnId: TURN } },
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    isStreaming: true,
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    streamId: "stream-wire",
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx, local: createStreamLocalState() };
}

function runStartOnly(frame: Record<string, unknown>) {
  const { state, ctx, local } = createCtx();
  const callId = String(frame.call_id);
  handleStreamEvent({ type: "tool_start", model_iteration_id: ITER, ...frame }, ctx, local);
  handleStreamEvent(
    {
      type: "tool_result",
      tool: frame.tool,
      call_id: callId,
      output: "ok",
      model_iteration_id: ITER,
    },
    ctx,
    local,
  );
  flushStreamText(TID);
  const segments = state.segmentsByThread[TID];
  return { segments, history: buildHistoryFromSegments(segments) };
}

function firstCall(history: HistoryEntry[]) {
  return history.find((entry) => entry.tool_calls?.length)?.tool_calls?.[0];
}

describe("工具调用按模型原样回放", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("只有 tool_start 时用 wire_name / wire_args，卡片仍展示改写后的调用", () => {
    const { segments, history } = runStartOnly({
      tool: "text_file",
      call_id: "c1",
      input: '{"action": "read", "path": "a.txt"}',
      wire_name: "read",
      wire_args: '{"path": "a.txt"}',
    });
    const segment = segments.find((s) => s.segType === "tool_call");
    expect(segment?.toolName).toBe("text_file");
    expect(segment?.content).toBe('{"action": "read", "path": "a.txt"}');
    expect(firstCall(history)).toEqual({
      id: "c1",
      name: "read",
      args: {},
      wire_args: '{"path": "a.txt"}',
    });
  });

  it("隐藏工具的原样调用也进历史", () => {
    const { history } = runStartOnly({
      tool: "ask_user",
      call_id: "c-ask",
      input: '{"question": "继续？"}',
      hidden: true,
      wire_name: "ask_user",
      wire_args: '{"input": "{\\"question\\": \\"继续？\\"}"}',
    });
    expect(firstCall(history)?.wire_args).toBe('{"input": "{\\"question\\": \\"继续？\\"}"}');
  });

  it("收到过流式参数时以段落原文为准，浮点、大整数与整数键序都不经 JSON.parse", () => {
    const { state, ctx, local } = createCtx();
    handleStreamEvent(
      {
        type: "tool_delta",
        name: "calc",
        args: LOSSY_ARGS,
        id: "c2",
        call_id: "c2",
        index: 0,
        model_iteration_id: ITER,
      },
      ctx,
      local,
    );
    handleStreamEvent(
      { type: "tool_start", tool: "calc", call_id: "c2", input: "{}", model_iteration_id: ITER },
      ctx,
      local,
    );
    flushStreamText(TID);
    const call = firstCall(buildHistoryFromSegments(state.segmentsByThread[TID]));
    expect(call?.wire_args).toBe(LOSSY_ARGS);
    expect(call?.args).toEqual({});
  });

  it("旧段落（没有 wire 元数据）用段落原文", () => {
    const { history } = runStartOnly({ tool: "shell", call_id: "c3", input: '{"command":"ls"}' });
    expect(firstCall(history)).toEqual({
      id: "c3",
      name: "shell",
      args: {},
      wire_args: '{"command":"ls"}',
    });
  });

  it("空参数不带 wire_args", () => {
    const { history } = runStartOnly({ tool: "now", call_id: "c4", input: "" });
    expect(firstCall(history)).toEqual({ id: "c4", name: "now", args: {} });
  });
});

describe("历史预算按参数原串计长", () => {
  const content = "x".repeat(200_000);
  const args = { action: "create", path: "big.txt", content };
  // 模型与 sidecar（json.dumps）发出的参数带分隔空格，比 JSON.stringify 的紧凑形式只长不短。
  const PYTHON_STYLE_WRITE = `{"action": "create", "path": "big.txt", "content": "${content}"}`;

  it("大文件写入的估算不比改前（JSON.stringify(args)）明显偏小", () => {
    const before = estimateHistoryChars([
      { type: "ai", role: "assistant", content: "", tool_calls: [{ id: "w", name: "f", args }] },
    ]);
    const after = estimateHistoryChars([
      {
        type: "ai",
        role: "assistant",
        content: "",
        tool_calls: [{ id: "w", name: "f", args: {}, wire_args: PYTHON_STYLE_WRITE }],
      },
    ]);
    expect(after).toBeGreaterThanOrEqual(before);
    expect(after).toBeGreaterThan(content.length);
  });

  it("旧形状仍按 args 计长", () => {
    const entries: HistoryEntry[] = [
      { type: "ai", role: "assistant", content: "", tool_calls: [{ id: "w", name: "f", args }] },
    ];
    expect(estimateHistoryChars(entries)).toBe(JSON.stringify(args).length);
  });
});
