/**
 * 收尾快照的落盘次序（真实 chatPersistence）。
 *
 * 故障：流结束前一刻的文本冲刷会登记一次流式尾随保存，手里握的是收尾前的快照；收尾随后用
 * `scheduleSave` 存带 endedAt 等收尾标记的快照，500ms 落盘，但尾随保存最迟 2s 后晚到，
 * 又把旧快照写回盘上。重启后最后一轮丢了 endedAt、中断标记、方案收尾态等。
 * 这里锁的是：token 帧后 1s 内 done，推进计时器后最后一次落盘带 endedAt。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { handleStreamEvent, createStreamLocalState, type StreamContext } from "./index";
import { flushStreamText, STREAM_TEXT_FLUSH_MS } from "./streamTextBuffer";

const invokeCmdMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { CMD } from "../../platform/commands";
import {
  resetChatPersistenceForTest,
  scheduleSave,
  STREAM_SAVE_INTERVAL_MS,
} from "../chatPersistence";
import { markThreadHydrated, resetThreadHydration } from "../chatHydrationGate";
import { clearAccountScopeToken, installAccountScopeToken } from "../../platform/accountScope";

const TID = "thread-persist-settle";
const TURN = "turn-assistant-1";
const STREAM = "stream-1";
/** done 帧距上一个 token 帧的间隔：落在流式节流窗口之内。 */
const DONE_AFTER_TOKEN_MS = 1000;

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
    scheduleSave,
  } as unknown as StreamContext;
  return { ctx, local: createStreamLocalState() };
}

/** 最后一次完整保存写下的段。 */
function lastSavedSegments(): ChatSegment[] {
  const saves = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE);
  const last = saves.at(-1)?.[1] as { data: string } | undefined;
  return last ? (JSON.parse(last.data) as ChatSegment[]) : [];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-12T00:00:00Z"));
  flushStreamText(TID);
  resetChatPersistenceForTest();
  resetThreadHydration();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p2_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p2_test",
    generation: 1,
  });
  markThreadHydrated(TID);
  invokeCmdMock.mockClear();
});

afterEach(() => {
  flushStreamText(TID);
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  vi.useRealTimers();
});

describe("收尾快照不被流式尾随保存盖回", () => {
  it("token 帧后 1s 内 done，最后落盘的段带 endedAt", async () => {
    const { ctx, local } = createCtx();

    handleStreamEvent({ type: "token", content: "你好" }, ctx, local);
    await vi.advanceTimersByTimeAsync(STREAM_TEXT_FLUSH_MS);
    handleStreamEvent({ type: "token", content: "，世界" }, ctx, local);
    await vi.advanceTimersByTimeAsync(DONE_AFTER_TOKEN_MS);
    handleStreamEvent({ type: "done" }, ctx, local);
    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS * 2);

    const turnSegments = lastSavedSegments().filter((s) => s.turnId === TURN);
    expect(turnSegments.map((s) => s.content).join("")).toContain("你好，世界");
    expect(turnSegments.length).toBeGreaterThan(0);
    for (const segment of turnSegments) {
      expect(segment.metadata?.endedAt).toEqual(expect.any(Number));
    }
  });
});
