/**
 * 流式回复中撤回：Host 确认取消之后，这条流仍可能有迟到帧（已在事件队列里的 token、
 * 文本合帧缓冲、节流保存的尾随落盘）。它们不能把被撤回的这一轮写回内存或数据库。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { SSE_AGENT_EVENT, SSE_STREAM_ID_FIELD } from "../../platform/events";
import { useChatStore } from "../chatStore";
import { createSegment } from "../renderTurns";
import { markThreadHydrated } from "../chatHydrationGate";
import { createStreamLocalState, handleStreamEvent, type StreamContext } from "../streamHandlers";
import { flushStreamText } from "../streamHandlers/streamTextBuffer";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const THREAD_ID = "thread-ws";
const USER_TURN_ID = "turn-user-ws";
const ASSISTANT_TURN_ID = "turn-assistant-ws";
const STREAM_ID = "stream-ws";
const LATE_TEXT = "迟到的回答";
/** 大于流式节流窗口，确保尾随落盘一定已触发。 */
const SAVE_SETTLE_MS = 10_000;

function streamContext(): StreamContext {
  return {
    threadId: THREAD_ID,
    streamId: STREAM_ID,
    assistantTurnId: ASSISTANT_TURN_ID,
    get: useChatStore.getState,
    set: useChatStore.setState,
    scheduleSave: vi.fn(),
  };
}

function lateTokenFrame(): Record<string, unknown> {
  return {
    type: SSE_AGENT_EVENT.TOKEN,
    [SSE_STREAM_ID_FIELD]: STREAM_ID,
    content: LATE_TEXT,
  };
}

function deliverLateFrame(): void {
  handleStreamEvent(lateTokenFrame(), streamContext(), createStreamLocalState());
  flushStreamText(THREAD_ID);
}

function savedPayloads(): string[] {
  return invokeCmdMock.mock.calls
    .filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE)
    .map(([, args]) => String((args as { data: string }).data));
}

function mockHost(onBoundary?: () => void): void {
  invokeCmdMock.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
      return [
        {
          thread_id: THREAD_ID,
          stream_id: STREAM_ID,
          assistant_turn_id: ASSISTANT_TURN_ID,
          status: "streaming",
        },
      ];
    }
    if (cmd === CMD.AGENT_ABORT_STREAM) {
      return { found: true, accepted: true, final_state: "cancelled" };
    }
    if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 3 }];
    if (cmd === CMD.THREAD_UPDATE) onBoundary?.();
    return undefined;
  });
}

describe("流式回复中撤回：迟到帧不复活被撤回的一轮", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    markThreadHydrated(THREAD_ID);
    useChatStore.setState({
      threads: [{ id: THREAD_ID, title: "T", createdAt: 1, updatedAt: 1, cacheEpoch: 3 }],
      activeThreadId: THREAD_ID,
      hydratedRevisionByThread: { [THREAD_ID]: 0 },
      segmentsByThread: {
        [THREAD_ID]: [
          createSegment(THREAD_ID, USER_TURN_ID, 1, "user", "user", "原问题"),
          createSegment(THREAD_ID, ASSISTANT_TURN_ID, 2, "assistant", "assistant_final", ""),
        ],
      },
      streamingByThread: {
        [THREAD_ID]: { streamId: STREAM_ID, turnId: ASSISTANT_TURN_ID },
      },
      statusTextByThread: {},
      completedUnreadThreadIds: [],
    });
  });

  afterEach(() => {
    flushStreamText(THREAD_ID);
    vi.useRealTimers();
  });

  it("截断完成后才到的 token 帧不会在内存里重建这一轮", async () => {
    mockHost();
    await expect(useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID)).resolves.toBe(
      "原问题",
    );

    deliverLateFrame();

    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toEqual([]);
    expect(useChatStore.getState().streamingByThread[THREAD_ID]).toBeUndefined();
  });

  it("取消之后、截断之前到达的帧不会被尾随落盘写回数据库", async () => {
    mockHost(deliverLateFrame);
    await useChatStore.getState().withdrawTurn(USER_TURN_ID, THREAD_ID);
    await vi.advanceTimersByTimeAsync(SAVE_SETTLE_MS);

    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toEqual([]);
    const saves = savedPayloads();
    expect(saves.length).toBeGreaterThan(0);
    const last = saves[saves.length - 1];
    expect(last).not.toContain(USER_TURN_ID);
    expect(last).not.toContain(LATE_TEXT);
  });
});
