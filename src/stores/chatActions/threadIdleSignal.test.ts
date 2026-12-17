import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type IdleHandler = (event: { payload: { thread_id: string; released_at_ms: number } }) => void;
const handlers = new Map<string, IdleHandler>();
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: (name: string, handler: IdleHandler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { EVENT } = await import("../../platform/events");
const {
  THREAD_IDLE_MARK_LIMIT,
  THREAD_IDLE_WAKE,
  recordThreadIdle,
  resetThreadIdleSignalForTests,
  threadIdleMark,
  waitForThreadIdle,
} = await import("./threadIdleSignal");

const THREAD = "thread-a";
const OTHER = "thread-b";
const FALLBACK_MS = 3_000;
/** 远小于兜底间隔：只用来把微任务跑完。 */
const TICK_MS = 1;

function emitIdle(threadId: string, releasedAt: number) {
  handlers.get(EVENT.HOST.AGENT_THREAD_IDLE)?.({
    payload: { thread_id: threadId, released_at_ms: releasedAt },
  });
}

/** 记下 Promise 是否已 resolve，以及 resolve 的值。 */
function track<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T } = { done: false };
  void promise.then((value) => {
    state.done = true;
    state.value = value;
  });
  return state;
}

describe("thread idle signal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    handlers.clear();
    resetThreadIdleSignalForTests();
  });

  afterEach(() => vi.useRealTimers());

  it("subscribes to agent_thread_idle on first use", () => {
    threadIdleMark(THREAD);
    expect(handlers.has(EVENT.HOST.AGENT_THREAD_IDLE)).toBe(true);
  });

  it("resolves as soon as the thread's idle event arrives, without waiting for the fallback", async () => {
    const wait = track(waitForThreadIdle(THREAD, FALLBACK_MS));
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait.done).toBe(false);

    emitIdle(THREAD, 10);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait).toEqual({ done: true, value: THREAD_IDLE_WAKE.IDLE });
  });

  it("falls back to the interval when no event arrives", async () => {
    const wait = track(waitForThreadIdle(THREAD, FALLBACK_MS));
    await vi.advanceTimersByTimeAsync(FALLBACK_MS - TICK_MS);
    expect(wait.done).toBe(false);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait).toEqual({ done: true, value: THREAD_IDLE_WAKE.FALLBACK });
  });

  it("does not hang when the event arrived before the wait was registered", async () => {
    const mark = threadIdleMark(THREAD);
    // 判忙之后、开始等待之前宿主就注销了流槽。
    emitIdle(THREAD, 20);
    const wait = track(waitForThreadIdle(THREAD, FALLBACK_MS, mark));
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait).toEqual({ done: true, value: THREAD_IDLE_WAKE.IDLE });
  });

  it("does not treat an already-seen event as new once the mark is taken again", async () => {
    threadIdleMark(THREAD); // 先订阅，下面这条事件才会被记下。
    emitIdle(THREAD, 30);
    expect(threadIdleMark(THREAD)).toBe(30);
    const wait = track(waitForThreadIdle(THREAD, FALLBACK_MS, threadIdleMark(THREAD)));
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait.done).toBe(false);
    // 重复投递同一个事件（或更早的事件）不算新的空闲。
    emitIdle(THREAD, 30);
    emitIdle(THREAD, 25);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(wait.done).toBe(false);
    await vi.advanceTimersByTimeAsync(FALLBACK_MS);
    expect(wait.value).toBe(THREAD_IDLE_WAKE.FALLBACK);
  });

  it("ignores idle events of other threads", async () => {
    const wait = track(waitForThreadIdle(THREAD, FALLBACK_MS));
    emitIdle(OTHER, 40);
    await vi.advanceTimersByTimeAsync(FALLBACK_MS - TICK_MS);
    expect(wait.done).toBe(false);
    expect(threadIdleMark(OTHER)).toBe(40);
    expect(threadIdleMark(THREAD)).toBe(0);
  });

  it("wakes every waiter of the thread at once", async () => {
    const first = track(waitForThreadIdle(THREAD, FALLBACK_MS));
    const second = track(waitForThreadIdle(THREAD, FALLBACK_MS));
    emitIdle(THREAD, 50);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(first.value).toBe(THREAD_IDLE_WAKE.IDLE);
    expect(second.value).toBe(THREAD_IDLE_WAKE.IDLE);
  });

  it("keeps the mark table bounded", () => {
    for (let i = 0; i <= THREAD_IDLE_MARK_LIMIT; i += 1) {
      recordThreadIdle({ thread_id: `t-${i}`, released_at_ms: i + 1 });
    }
    // 最早释放的那条被挤掉，最新的仍在。
    expect(threadIdleMark("t-0")).toBe(0);
    expect(threadIdleMark(`t-${THREAD_IDLE_MARK_LIMIT}`)).toBe(THREAD_IDLE_MARK_LIMIT + 1);
  });
});
