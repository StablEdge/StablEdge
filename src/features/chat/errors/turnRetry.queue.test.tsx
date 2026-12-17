/**
 * 错误条重试（Q-86）与预发送队列：pausesQueue 的错误让队列停住；点重试开流时 beginTurn
 * 解除暂停，重跑成功收尾后接着发队首，重跑再失败则按 pausesQueue 重新停住。不自动重发。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, DAB_ERROR_CODE } from "../../../entities/errors";
import { CMD } from "../../../platform/commands";
import { markThreadHydrated } from "../../../stores/chatHydrationGate";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { createSegment } from "../../../stores/renderTurns";
import { resetQueueDispatchForTests } from "../queue/queueDispatch";
import { useQueuedMessages } from "../queue/useQueuedMessages";
import { createChatErrorNotice } from "./errorNoticeFactory";
import { resetTurnRetryForTests, retryFailedTurn } from "./turnRetry";
import { rememberRetryableTurn, resetRetryableTurnsForTests } from "./turnRetryRegistry";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../plugin-workspace/agentBindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentBindings")>()),
  withPluginBindings: (options: unknown) => options,
}));

const T = "thread-retry-queue";
const USER_TURN = "turn-user-q1";
const ASSISTANT_TURN = "turn-assistant-q1";
const STREAM = "stream-q1";
const RERUN_STREAM = { turnId: "turn-assistant-q2", streamId: "stream-q2" };

const originalSendMessage = useChatStore.getState().sendMessage;
/** 店里的 sendMessage（重跑走它）：开流即清错误条、进入流式。 */
const rerunSend = vi.fn(() =>
  useChatStore.setState({ errorNoticeByThread: {}, streamingByThread: { [T]: RERUN_STREAM } }),
);

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });

function failedTurnNotice() {
  const detail = createDabErrorDetail(DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE, "down", {
    retryable: true,
  });
  return createChatErrorNotice({ threadId: T, detail, streamId: STREAM });
}

/** 一轮带 pausesQueue 错误结束：用户段已落盘、错误条挂着、流式结束。 */
function failTheTurn() {
  const userSeg = createSegment(T, USER_TURN, 1, "user", "user", "原问题");
  rememberRetryableTurn({
    tid: T,
    streamId: STREAM,
    userTurnId: USER_TURN,
    userSegmentId: userSeg.id,
    assistantTurnId: ASSISTANT_TURN,
    message: { content: "原问题", modelKey: "claude" },
  });
  const notice = failedTurnNotice();
  expect(notice.decision.pausesQueue).toBe(true);
  act(() =>
    useChatStore.setState({
      segmentsByThread: { [T]: [userSeg] },
      errorNoticeByThread: { [T]: notice },
      streamingByThread: {},
    }),
  );
}

function setup() {
  const queueSend = vi.fn();
  act(() =>
    useChatStore.setState({
      streamingByThread: { [T]: { turnId: ASSISTANT_TURN, streamId: STREAM } },
    }),
  );
  const hook = renderHook(() =>
    useQueuedMessages({ threadId: T, blocked: false, sendMessage: queueSend }),
  );
  act(() => hook.result.current.enqueue({ threadId: T, content: "排队的下一条" }));
  return { queueSend };
}

const paused = () => useQueuedMessageStore.getState().pausedByThread[T];

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  invokeCmd.mockImplementation(async (cmd: string) =>
    cmd === CMD.AGENT_ACTIVE_STREAMS ? [] : undefined,
  );
  resetQueueDispatchForTests();
  resetRetryableTurnsForTests();
  resetTurnRetryForTests();
  markThreadHydrated(T);
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  useChatStore.setState({
    threads: [{ id: T, title: "Thread", createdAt: 1, updatedAt: 1 }],
    hydratedRevisionByThread: { [T]: 0 },
    renderPagesByThread: {},
    errorNoticeByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    sendMessage: rerunSend,
  });
});

afterEach(() => {
  useChatStore.setState({ sendMessage: originalSendMessage });
  vi.useRealTimers();
});

describe("retry and the pre-send queue", () => {
  it("unpauses on rerun and sends the queue head after the rerun succeeds", async () => {
    const { queueSend } = setup();
    failTheTurn();
    await settle();
    expect(paused()).toBe(true);
    expect(queueSend).not.toHaveBeenCalled();

    await act(async () => {
      await expect(retryFailedTurn(T)).resolves.toBe(true);
    });
    expect(rerunSend).toHaveBeenCalledOnce();
    expect(paused()).toBe(false);
    expect(queueSend).not.toHaveBeenCalled();

    act(() => useChatStore.setState({ streamingByThread: {} }));
    await settle();
    expect(queueSend).toHaveBeenCalledOnce();
    expect(queueSend.mock.calls[0][0].content).toBe("排队的下一条");
    expect(rerunSend).toHaveBeenCalledOnce();
  });

  it("pauses again when the rerun fails with the same error, without resending", async () => {
    const { queueSend } = setup();
    failTheTurn();
    await act(async () => {
      await retryFailedTurn(T);
    });
    expect(paused()).toBe(false);

    act(() =>
      useChatStore.setState({
        errorNoticeByThread: { [T]: failedTurnNotice() },
        streamingByThread: {},
      }),
    );
    await settle();
    expect(paused()).toBe(true);
    expect(queueSend).not.toHaveBeenCalled();
    expect(rerunSend).toHaveBeenCalledOnce();
  });
});
