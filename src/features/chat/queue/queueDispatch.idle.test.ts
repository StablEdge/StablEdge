import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMessageOptions } from "../../../entities/chat/segmentTypes";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../plugin-workspace/agentBindings", () => ({
  withPluginBindings: (options: unknown) => options,
}));
type IdleHandler = (event: { payload: { thread_id: string; released_at_ms: number } }) => void;
const handlers = new Map<string, IdleHandler>();
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: (name: string, handler: IdleHandler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { CMD } = await import("../../../platform/commands");
const { EVENT } = await import("../../../platform/events");
const { SEND_REJECT_REASON } = await import("../../../entities/chat/segmentTypes");
const { useQueuedMessageStore } = await import("../../../stores/queuedMessageStore");
const { resetThreadIdleSignalForTests } =
  await import("../../../stores/chatActions/threadIdleSignal");
const {
  QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS,
  QUEUE_STREAM_ACTIVE_RETRY_MS,
  dispatchQueued,
  resetQueueDispatchForTests,
} = await import("./queueDispatch");

const THREAD = "thread-q";
const OTHER = "thread-other";
/** 远小于兜底间隔：只用来把异步判忙跑完。 */
const TICK_MS = 5;
/** 改间隔前的旧窗口（1s × 10），新窗口不得更短。 */
const LEGACY_WINDOW_MS = 10_000;

let hostBusy = false;
let releasedAt = 0;

function emitIdle(threadId: string) {
  releasedAt += 1;
  handlers.get(EVENT.HOST.AGENT_THREAD_IDLE)?.({
    payload: { thread_id: threadId, released_at_ms: releasedAt },
  });
}

const queued = () =>
  (useQueuedMessageStore.getState().queueByThread[THREAD] ?? []).map((m) => m.options.content);

function dispatch(sendMessage: (options: SendMessageOptions) => void) {
  return dispatchQueued({ threadId: THREAD, sendMessage, canSend: () => true });
}

describe("queue dispatch waits for agent_thread_idle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hostBusy = false;
    handlers.clear();
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.AGENT_ACTIVE_STREAMS && hostBusy ? [{ thread_id: THREAD, stream_id: "old" }] : [],
    );
    resetQueueDispatchForTests();
    resetThreadIdleSignalForTests();
    useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
    useQueuedMessageStore.getState().enqueue(THREAD, { threadId: THREAD, content: "next" });
  });

  afterEach(() => vi.useRealTimers());

  it("keeps the total wait window at least as long as before", () => {
    expect(QUEUE_STREAM_ACTIVE_RETRY_MS * QUEUE_STREAM_ACTIVE_MAX_ATTEMPTS).toBeGreaterThanOrEqual(
      LEGACY_WINDOW_MS,
    );
  });

  it("sends right after the Host announces idle, without waiting for the fallback", async () => {
    hostBusy = true;
    const sendMessage = vi.fn();
    void dispatch(sendMessage);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).not.toHaveBeenCalled();

    hostBusy = false;
    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual([]);
  });

  it("falls back to the retry interval when no idle event arrives", async () => {
    hostBusy = true;
    const sendMessage = vi.fn();
    void dispatch(sendMessage);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    hostBusy = false;
    await vi.advanceTimersByTimeAsync(QUEUE_STREAM_ACTIVE_RETRY_MS - TICK_MS * 2);
    expect(sendMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TICK_MS * 2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("does not hang when the idle event lands while the busy check is in flight", async () => {
    hostBusy = true;
    invokeCmd.mockImplementationOnce(async () => {
      // 判忙查询返回之前宿主就注销了流槽、发出了事件。
      emitIdle(THREAD);
      return [{ thread_id: THREAD, stream_id: "old" }];
    });
    const sendMessage = vi.fn();
    void dispatch(sendMessage);
    hostBusy = false;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("is not woken by another thread's idle event", async () => {
    hostBusy = true;
    const sendMessage = vi.fn();
    void dispatch(sendMessage);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    hostBusy = false;
    emitIdle(OTHER);
    await vi.advanceTimersByTimeAsync(QUEUE_STREAM_ACTIVE_RETRY_MS - TICK_MS * 2);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("resends a send refused for an active stream as soon as the Host announces idle", async () => {
    const sendMessage = vi
      .fn()
      .mockImplementationOnce((options: SendMessageOptions) =>
        options.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
      );
    void dispatch(sendMessage);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual(["next"]);

    emitIdle(THREAD);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([]);
  });
});
