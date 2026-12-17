/**
 * 错误条重试（Q-86）：按原用户段原地重跑，不写新用户段、不留失败轮的回答片段、防连点。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, DAB_ERROR_CODE } from "../../../entities/errors";
import type { ChatSegment } from "../../../entities/chat/types";
import { CMD } from "../../../platform/commands";
import { markThreadHydrated } from "../../../stores/chatHydrationGate";
import { useChatStore } from "../../../stores/chatStore";
import { createSegment } from "../../../stores/renderTurns";
import { createChatErrorNotice } from "./errorNoticeFactory";
import { resetTurnRetryForTests, retryableTurnOf, retryFailedTurn } from "./turnRetry";
import { rememberRetryableTurn, resetRetryableTurnsForTests } from "./turnRetryRegistry";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../plugin-workspace/agentBindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentBindings")>()),
  withPluginBindings: (options: unknown) => options,
}));

const T = "thread-retry";
const USER_TURN = "turn-user-r1";
const ASSISTANT_TURN = "turn-assistant-r1";
const STREAM = "stream-r1";
const ORIGINAL = "原问题";

const sendMessageMock = vi.fn();
const originalSendMessage = useChatStore.getState().sendMessage;

function baseSegments(): ChatSegment[] {
  return [
    createSegment(T, "turn-user-r0", 1, "user", "user", "更早的问题"),
    createSegment(T, "turn-assistant-r0", 2, "assistant", "assistant_final", "更早的回答"),
    createSegment(T, USER_TURN, 3, "user", "user", ORIGINAL),
  ];
}

function seed(extra: ChatSegment[] = [], retryable = true): ChatSegment {
  const segments = [...baseSegments(), ...extra];
  const userSeg = segments[2];
  rememberRetryableTurn({
    tid: T,
    streamId: STREAM,
    userTurnId: USER_TURN,
    userSegmentId: userSeg.id,
    assistantTurnId: ASSISTANT_TURN,
    message: { content: ORIGINAL, modelKey: "claude", chatMode: "agent", onRejected: vi.fn() },
  });
  const detail = createDabErrorDetail(DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE, "down", {
    retryable,
  });
  useChatStore.setState({
    threads: [{ id: T, title: "Thread", createdAt: 1, updatedAt: 1, cacheEpoch: 2 }],
    activeThreadId: T,
    hydratedRevisionByThread: { [T]: 0 },
    segmentsByThread: { [T]: segments },
    renderPagesByThread: {},
    streamingByThread: {},
    errorNoticeByThread: { [T]: createChatErrorNotice({ threadId: T, detail, streamId: STREAM }) },
    sendMessage: sendMessageMock,
  });
  return userSeg;
}

function userSegments(): ChatSegment[] {
  return (useChatStore.getState().segmentsByThread[T] || []).filter((s) => s.role === "user");
}

function invoked(): string[] {
  return invokeCmdMock.mock.calls.map(([cmd]) => cmd as string);
}

describe("retryFailedTurn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRetryableTurnsForTests();
    resetTurnRetryForTests();
    markThreadHydrated(T);
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_LIST) return [{ id: T, cache_epoch: 2 }];
      if (cmd === CMD.THREAD_MESSAGES_SAVE) return 1;
      return undefined;
    });
  });

  afterEach(() => {
    useChatStore.setState({ sendMessage: originalSendMessage });
  });

  it("reruns on the persisted user segment without writing a new one", async () => {
    const userSeg = seed();

    await expect(retryFailedTurn(T)).resolves.toBe(true);

    expect(sendMessageMock).toHaveBeenCalledOnce();
    const options = sendMessageMock.mock.calls[0][0];
    expect(options).toMatchObject({
      threadId: T,
      content: ORIGINAL,
      rerunUserSegment: { id: userSeg.id, turnId: USER_TURN },
    });
    expect(options.onRejected).toBeUndefined();
    expect(userSegments().map((s) => s.id)).toEqual([expect.any(String), userSeg.id]);
    expect(useChatStore.getState().errorNoticeByThread[T]).toBeUndefined();
    // 没有可见输出：不提交历史边界，删除随 sendMessage 的立即落盘写库。
    expect(invoked()).not.toContain(CMD.THREAD_MESSAGES_SAVE);
  });

  it("drops the failed turn's partial text output and commits a history boundary", async () => {
    const userSeg = seed([
      createSegment(T, ASSISTANT_TURN, 4, "assistant", "thinking", "想了一半"),
      createSegment(T, ASSISTANT_TURN, 5, "assistant", "assistant_final", "答了一半"),
    ]);

    await expect(retryFailedTurn(T)).resolves.toBe(true);

    const kept = useChatStore.getState().segmentsByThread[T];
    expect(kept.map((s) => s.seqNo)).toEqual([1, 2, 3]);
    expect(kept[2].id).toBe(userSeg.id);
    expect(invoked()).toEqual(
      expect.arrayContaining([CMD.THREAD_UPDATE, CMD.THREAD_MESSAGES_SAVE]),
    );
    const thread = useChatStore.getState().threads.find((item) => item.id === T);
    expect(thread?.cacheBoundaryPending).toEqual({ reason: "withdraw", baseCacheEpoch: 2 });
    expect(sendMessageMock).toHaveBeenCalledOnce();
  });

  it("sends only once when clicked twice in a row", async () => {
    seed();

    const results = await Promise.all([retryFailedTurn(T), retryFailedTurn(T)]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(sendMessageMock).toHaveBeenCalledOnce();
  });

  it("does nothing for a notice of another stream or one that cannot retry", async () => {
    seed();
    const notice = useChatStore.getState().errorNoticeByThread[T];
    useChatStore.setState({ errorNoticeByThread: { [T]: { ...notice, streamId: "stream-x" } } });
    await expect(retryFailedTurn(T)).resolves.toBe(false);

    seed([], false);
    expect(retryableTurnOf(useChatStore.getState(), T, notice)).not.toBeNull();
    await expect(retryFailedTurn(T)).resolves.toBe(false);

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().errorNoticeByThread[T]).toBeDefined();
  });

  it("offers no retry when a steer was injected into the failed turn", () => {
    seed([
      createSegment(T, ASSISTANT_TURN, 4, "assistant", "assistant_final", "答了一半"),
      createSegment(T, `${ASSISTANT_TURN}-steer-1`, 5, "user", "user", "插话"),
    ]);
    const state = useChatStore.getState();

    expect(retryableTurnOf(state, T, state.errorNoticeByThread[T])).toBeNull();
  });

  it.each([
    ["tool_call", "assistant"],
    ["tool_result", "tool"],
    ["tool_permission", "assistant"],
    ["worker_group", "assistant"],
  ] as const)("offers no retry once the failed turn ran a tool (%s)", async (segType, role) => {
    seed([
      createSegment(T, ASSISTANT_TURN, 4, "assistant", "thinking", "想了一半"),
      createSegment(T, ASSISTANT_TURN, 5, role, segType, "write_file"),
    ]);
    const state = useChatStore.getState();

    // 按钮由 retryableTurnOf 决定：为 null 时错误条不显示「重试」。
    expect(retryableTurnOf(state, T, state.errorNoticeByThread[T])).toBeNull();
    await expect(retryFailedTurn(T)).resolves.toBe(false);
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().segmentsByThread[T]).toHaveLength(5);
    expect(useChatStore.getState().errorNoticeByThread[T]).toBeDefined();
  });

  it("offers no retry while the thread is streaming", () => {
    seed();
    useChatStore.setState({
      streamingByThread: { [T]: { turnId: "turn-assistant-r2", streamId: "stream-r2" } },
    });
    const state = useChatStore.getState();

    expect(retryableTurnOf(state, T, state.errorNoticeByThread[T])).toBeNull();
  });
});
