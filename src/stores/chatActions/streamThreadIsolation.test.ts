/**
 * 两条并行流的线程隔离回归。
 *
 * 宿主把每一帧广播给所有 `agent_stream` 监听者，前端靠 `stream_id` 过滤、再按宿主注入的
 * `stream_thread_id` 守卫。这里让每个监听器都收到每一帧，交错发送 A / B 两条流的思考、
 * 正文、工具帧（含无 call_id 的 tool_delta 与带 worker_id 的子代理帧），再补一帧
 * 「stream=A 但 stream_thread_id=B」的异常帧，锁住：
 * - 段只进各自的线程与 turn，worker 帧只进子线程；
 * - 异常帧被丢弃并告警；
 * - done 前后段数与 tool_call 数不减少，渲染投影后的工具 / 推理数与原始段一致。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { payload: unknown }) => void;
const listeners = vi.hoisted(() => [] as Listener[]);

vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async (_name: string, handler: Listener) => {
    listeners.push(handler);
    return () => {
      const index = listeners.indexOf(handler);
      if (index >= 0) listeners.splice(index, 1);
    };
  }),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => []) }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../chatPersistence", () => ({
  scheduleSave: vi.fn(),
  scheduleStreamingSave: vi.fn(),
  saveThreadNow: vi.fn(),
}));
vi.mock("../../platform/accountScope", () => ({
  captureAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
  requireAccountScopeToken: () => "scope-token",
  isCurrentAccountScopeToken: () => true,
}));
vi.mock("../streamHandlers/streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
  notifyPendingApproval: vi.fn(),
  notifyPlanConfirmation: vi.fn(),
}));

import type { ChatSegment } from "../../entities/chat/types";
import { subagentThreadId } from "../../entities/chat/types";
import { logger } from "../../platform/log";
import { SSE_STREAM_ID_FIELD, SSE_STREAM_THREAD_ID_FIELD } from "../../platform/events";
import type { ChatState } from "../chatState";
import { buildRenderTurns, createSegment } from "../renderTurns";
import { buildTurnSegments } from "../../features/chat/turn-fold/foldPlan";
import { attachStreamListener, resetStreamBindings } from "./streamRecovery";

const A = { thread_id: "thread-A", stream_id: "stream-A", assistant_turn_id: "turn-A" };
const B = { thread_id: "thread-B", stream_id: "stream-B", assistant_turn_id: "turn-B" };
const WORKER = "w-A1";

function createStore() {
  const state = {
    activeThreadId: A.thread_id,
    chatGroups: [],
    segmentsByThread: {
      [A.thread_id]: [createSegment(A.thread_id, "turn-user-A", 1, "user", "user", "问 A")],
      [B.thread_id]: [createSegment(B.thread_id, "turn-user-B", 1, "user", "user", "问 B")],
    },
    renderPagesByThread: {},
    streamingByThread: {
      [A.thread_id]: { streamId: A.stream_id, turnId: A.assistant_turn_id },
      [B.thread_id]: { streamId: B.stream_id, turnId: B.assistant_turn_id },
    },
    statusTextByThread: {},
    statusText: null,
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
    subagentTabs: {},
    isStreaming: true,
  } as unknown as ChatState;
  const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  };
  return { state, set, get: () => state };
}

function broadcast(stream: typeof A, frame: Record<string, unknown>, threadOverride?: string) {
  const payload = {
    ...frame,
    [SSE_STREAM_ID_FIELD]: stream.stream_id,
    [SSE_STREAM_THREAD_ID_FIELD]: threadOverride ?? stream.thread_id,
  };
  for (const listener of [...listeners]) listener({ payload });
}

function interleave(stream: typeof A, tag: string) {
  return [
    () => broadcast(stream, { type: "thinking", content: `${tag} 想一想` }),
    // 与 sidecar 一致：首个增量带 `id`，后续增量既无 call_id 也无 id，靠「当前活跃调用」归并。
    () =>
      broadcast(stream, {
        type: "tool_delta",
        id: `call-${tag}`,
        name: "text_file",
        args: '{"path":',
      }),
    () => broadcast(stream, { type: "tool_delta", args: `"${tag}.txt"}` }),
    () =>
      broadcast(stream, {
        type: "tool_start",
        call_id: `call-${tag}`,
        tool: "text_file",
        input: `{"path":"${tag}.txt"}`,
      }),
    () => broadcast(stream, { type: "tool_result", call_id: `call-${tag}`, output: "ok" }),
    () => broadcast(stream, { type: "thinking", content: `${tag} 再想` }),
    () => broadcast(stream, { type: "token", content: `${tag} 结论` }),
  ];
}

const ofTurn = (segs: ChatSegment[], turnId: string) => segs.filter((s) => s.turnId === turnId);
const count = (segs: ChatSegment[], segType: string) =>
  segs.filter((s) => s.segType === segType).length;

describe("并行流的线程隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.length = 0;
    resetStreamBindings();
  });

  it("交错帧只进各自线程；异常帧丢弃并告警；定稿不丢段", async () => {
    const { state, set, get } = createStore();
    await attachStreamListener(A, set, get);
    await attachStreamListener(B, set, get);
    expect(listeners).toHaveLength(2);

    const stepsA = interleave(A, "A");
    const stepsB = interleave(B, "B");
    for (let i = 0; i < stepsA.length; i += 1) {
      stepsA[i]();
      stepsB[i]();
      if (i === 2) {
        broadcast(A, {
          type: "worker_tool_start",
          worker_id: WORKER,
          call_id: "wcall-1",
          tool: "text_file",
          input: "{}",
        });
      }
    }
    // 宿主若错把 B 的线程挂在 A 的流上：stream 过滤放行，线程守卫必须拦下。
    broadcast(A, { type: "token", content: "不该出现" }, B.thread_id);
    expect(
      vi.mocked(logger.warn).mock.calls.some((c) => String(c[0]).includes("[stream:guard]")),
    ).toBe(true);

    // flush 合帧缓冲：任意非文本帧都会先冲刷，这里用 ping 之外的 status 帧。
    broadcast(A, { type: "status", text: "" });
    broadcast(B, { type: "status", text: "" });
    const beforeA = ofTurn(state.segmentsByThread[A.thread_id], A.assistant_turn_id);
    const beforeB = ofTurn(state.segmentsByThread[B.thread_id], B.assistant_turn_id);

    broadcast(A, { type: "done" });
    broadcast(B, { type: "done" });
    // 已 done 的流再来同 stream 的帧会被 detach 掉，监听者应已清空。
    expect(listeners).toHaveLength(0);

    const segsA = state.segmentsByThread[A.thread_id];
    const segsB = state.segmentsByThread[B.thread_id];
    for (const seg of segsA) expect(seg.threadId).toBe(A.thread_id);
    for (const seg of segsB) expect(seg.threadId).toBe(B.thread_id);
    const turnA = ofTurn(segsA, A.assistant_turn_id);
    const turnB = ofTurn(segsB, B.assistant_turn_id);
    expect(turnA.every((s) => !s.content.includes("B ") && !s.content.includes("不该出现"))).toBe(
      true,
    );
    expect(turnB.every((s) => !s.content.includes("A "))).toBe(true);
    expect(ofTurn(segsA, B.assistant_turn_id)).toEqual([]);
    expect(ofTurn(segsB, A.assistant_turn_id)).toEqual([]);

    // worker 帧只进子线程。
    const child = state.segmentsByThread[subagentThreadId(WORKER)] ?? [];
    expect(count(child, "tool_call")).toBe(1);
    expect(turnA.some((s) => s.toolCallId === "wcall-1")).toBe(false);
    expect(turnB.some((s) => s.toolCallId === "wcall-1")).toBe(false);

    // done 前后段数与 tool_call 数不减少。
    expect(turnA.length).toBeGreaterThanOrEqual(beforeA.length);
    expect(count(turnA, "tool_call")).toBeGreaterThanOrEqual(count(beforeA, "tool_call"));
    expect(turnB.length).toBeGreaterThanOrEqual(beforeB.length);
    expect(count(turnA, "tool_call")).toBe(1);
    expect(count(turnA, "thinking")).toBe(2);

    // 渲染投影：工具数与原始 tool_call 段一致；推理 part 数与原始 thinking 段一致
    // （两段思考之间隔着工具，不会被合并）。
    for (const [segs, turnId] of [
      [segsA, A.assistant_turn_id],
      [segsB, B.assistant_turn_id],
    ] as const) {
      const turn = buildRenderTurns(segs).find(
        (t) => t.turnId === turnId && t.role === "assistant",
      );
      expect(turn).toBeDefined();
      const parts = turn!.parts;
      const toolCalls = parts.flatMap((p) => (p.type === "tool_call" ? p.toolCalls : []));
      const thinkingParts = parts.filter((p) => p.type === "thinking");
      const raw = ofTurn(segs, turnId);
      expect(toolCalls).toHaveLength(count(raw, "tool_call"));
      expect(thinkingParts).toHaveLength(count(raw, "thinking"));
      const fold = buildTurnSegments(parts).find((s) => s.kind === "fold");
      expect(fold).toMatchObject({ toolCount: count(raw, "tool_call"), thinkingCount: 2 });
    }
  });
});
