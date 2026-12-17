import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const {
  BACKGROUND_STREAM_ACTIVE_RETRY_MS,
  ensureBackgroundPolling,
  resetBackgroundPollingForTests,
} = await import("./backgroundSubagentPoller");
const { useBackgroundSubagentStore } = await import("./backgroundSubagentStore");
const { resetTurnCompletionForTests } = await import("./turnCompletionNotice");

const THREAD = "thread-1";

type Options = {
  onRejected?: (reason?: string) => void;
  onUserSegmentSaved?: () => void;
};

const callsOf = (cmd: string) => invokeCmd.mock.calls.filter(([name]) => name === cmd);
const settleCalls = () => callsOf(CMD.AGENT_WORKERS_SETTLE).map(([, args]) => args);
const delivered = () =>
  settleCalls().some((args) => (args as { delivered: boolean }).delivered === true);

/**
 * 结论一直待送达，直到结算为已送达；Host 活动流表由 `hostBusy()` 决定（前端始终空闲）。
 * `onClaim` 在每次认领时调用，便于模拟「认领之后 Host 才忙起来」。
 */
function pendingResults(hostBusy: () => boolean, onClaim?: () => void) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
      return hostBusy() ? [{ thread_id: THREAD, stream_id: "old" }] : [];
    }
    if (cmd === CMD.AGENT_WORKERS_CLAIM) {
      onClaim?.();
      return { claim_id: "c1", results: [{}], content: "结论" };
    }
    if (cmd === CMD.AGENT_WORKERS_SETTLE) return { settled: 1 };
    return { events: [], cursor: 1, running: [], undelivered: delivered() ? 0 : 1 };
  });
}

describe("background wake against a stream the Host is still finishing", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetBackgroundPollingForTests();
    resetTurnCompletionForTests();
    useBackgroundSubagentStore.setState({ byThread: {} });
    useChatStore.setState({
      segmentsByThread: { [THREAD]: [] },
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
    });
  });

  afterEach(() => vi.useRealTimers());

  it("does not claim while the Host still holds a stream although the UI is idle", async () => {
    let busy = true;
    pendingResults(() => busy);
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(BACKGROUND_STREAM_ACTIVE_RETRY_MS * 3);
    expect(callsOf(CMD.AGENT_WORKERS_CLAIM)).toHaveLength(0);
    expect(sendMessage).not.toHaveBeenCalled();

    busy = false;
    await vi.advanceTimersByTimeAsync(BACKGROUND_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("releases the claim without sending when the Host turns busy after the claim", async () => {
    let busy = false;
    pendingResults(
      () => busy,
      () => (busy = true),
    );
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);
  });

  it("backs off after an active-stream rejection and redelivers exactly once", async () => {
    pendingResults(() => false);
    sendMessage
      .mockImplementationOnce((options: Options) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      )
      .mockImplementation((options: Options) => options.onUserSegmentSaved?.());
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(settleCalls()).toEqual([{ threadId: THREAD, claimId: "c1", delivered: false }]);

    await vi.advanceTimersByTimeAsync(BACKGROUND_STREAM_ACTIVE_RETRY_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(settleCalls()).toEqual([
      { threadId: THREAD, claimId: "c1", delivered: false },
      { threadId: THREAD, claimId: "c1", delivered: true },
    ]);

    await vi.advanceTimersByTimeAsync(BACKGROUND_STREAM_ACTIVE_RETRY_MS * 5);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
