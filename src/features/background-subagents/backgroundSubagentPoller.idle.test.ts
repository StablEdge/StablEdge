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
type IdleHandler = (event: { payload: { thread_id: string; released_at_ms: number } }) => void;
const handlers = new Map<string, IdleHandler>();
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (name: string, handler: IdleHandler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { useChatStore } = await import("../../stores/chatStore");
const { CMD } = await import("../../platform/commands");
const { EVENT } = await import("../../platform/events");
const { SEND_REJECT_REASON } = await import("../../entities/chat/segmentTypes");
const { resetThreadIdleSignalForTests } = await import("../../stores/chatActions/threadIdleSignal");
const {
  BACKGROUND_STREAM_ACTIVE_RETRY_MS,
  ensureBackgroundPolling,
  resetBackgroundPollingForTests,
} = await import("./backgroundSubagentPoller");
const { useBackgroundSubagentStore } = await import("./backgroundSubagentStore");
const { resetTurnCompletionForTests } = await import("./turnCompletionNotice");

const THREAD = "thread-1";
const OTHER = "thread-other";
/** 远小于兜底间隔：只用来把轮询、认领这些异步步骤跑完。 */
const TICK_MS = 20;

let hostBusy = false;
let releasedAt = 0;

function emitIdle(threadId: string) {
  releasedAt += 1;
  handlers.get(EVENT.HOST.AGENT_THREAD_IDLE)?.({
    payload: { thread_id: threadId, released_at_ms: releasedAt },
  });
}

const callsOf = (cmd: string) => invokeCmd.mock.calls.filter(([name]) => name === cmd);
const delivered = () =>
  callsOf(CMD.AGENT_WORKERS_SETTLE).some(([, a]) => (a as { delivered: boolean }).delivered);

describe("background wake waits for agent_thread_idle", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    hostBusy = false;
    handlers.clear();
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetBackgroundPollingForTests();
    resetTurnCompletionForTests();
    resetThreadIdleSignalForTests();
    useBackgroundSubagentStore.setState({ byThread: {} });
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        return hostBusy ? [{ thread_id: THREAD, stream_id: "old" }] : [];
      }
      if (cmd === CMD.AGENT_WORKERS_CLAIM)
        return { claim_id: "c1", results: [{}], content: "结论" };
      if (cmd === CMD.AGENT_WORKERS_SETTLE) return { settled: 1 };
      return { events: [], cursor: 1, running: [], undelivered: delivered() ? 0 : 1 };
    });
    useChatStore.setState({
      segmentsByThread: { [THREAD]: [] },
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
    });
  });

  afterEach(() => vi.useRealTimers());

  it("wakes right after the Host announces idle instead of waiting for the fallback", async () => {
    hostBusy = true;
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(callsOf(CMD.AGENT_WORKERS_CLAIM)).toHaveLength(0);

    hostBusy = false;
    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("falls back to the interval and ignores other threads' idle events", async () => {
    hostBusy = true;
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    hostBusy = false;
    emitIdle(OTHER);
    await vi.advanceTimersByTimeAsync(BACKGROUND_STREAM_ACTIVE_RETRY_MS - TICK_MS * 2);
    expect(sendMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TICK_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("re-wakes right after idle following an active-stream rejection", async () => {
    sendMessage
      .mockImplementationOnce((options: { onRejected?: (reason?: string) => void }) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      )
      .mockImplementation((options: { onUserSegmentSaved?: () => void }) =>
        options.onUserSegmentSaved?.(),
      );
    ensureBackgroundPolling(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(delivered()).toBe(true);
  });
});
