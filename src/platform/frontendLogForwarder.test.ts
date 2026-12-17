import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FRONTEND_LOG_DROPPED_PREFIX,
  FRONTEND_LOG_FLUSH_INTERVAL_MS,
  FRONTEND_LOG_LEVEL,
  FRONTEND_LOG_MAX_BATCH_ENTRIES,
  FRONTEND_LOG_MAX_MESSAGE_CHARS,
  FRONTEND_LOG_MAX_PENDING_ENTRIES,
  FRONTEND_LOG_MIN_SEND_INTERVAL_MS,
  FRONTEND_LOG_TRUNCATION_SUFFIX,
} from "./frontendLogConstants";
import {
  createFrontendLogForwarder,
  truncateLogMessage,
  type FrontendLogEntry,
} from "./frontendLogForwarder";

const { WARN, ERROR } = FRONTEND_LOG_LEVEL;

function setup(send = vi.fn((_entries: FrontendLogEntry[]) => Promise.resolve())) {
  const forwarder = createFrontendLogForwarder({ send, now: () => Date.now() });
  return { forwarder, send };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("frontendLogForwarder", () => {
  it("积攒到定时器到期才一次性发送", async () => {
    const { forwarder, send } = setup();
    forwarder.enqueue(WARN, "a");
    forwarder.enqueue(ERROR, "b");
    expect(send).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual([
      { level: WARN, message: "a", count: 1 },
      { level: ERROR, message: "b", count: 1 },
    ]);
  });

  it("同级别同正文高频重复时合并计数", async () => {
    const { forwarder, send } = setup();
    for (let i = 0; i < 30; i += 1) forwarder.enqueue(WARN, "[withdraw] failed");
    forwarder.enqueue(ERROR, "[withdraw] failed");

    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(send.mock.calls[0][0]).toEqual([
      { level: WARN, message: "[withdraw] failed", count: 30 },
      { level: ERROR, message: "[withdraw] failed", count: 1 },
    ]);
  });

  it("攒满一批立即发送，且两次发送之间至少间隔最小间隔", async () => {
    const { forwarder, send } = setup();
    for (let i = 0; i < FRONTEND_LOG_MAX_BATCH_ENTRIES; i += 1) forwarder.enqueue(WARN, `m${i}`);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(FRONTEND_LOG_MAX_BATCH_ENTRIES);

    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < FRONTEND_LOG_MAX_BATCH_ENTRIES; i += 1) forwarder.enqueue(WARN, `n${i}`);
    expect(send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_MIN_SEND_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toHaveLength(FRONTEND_LOG_MAX_BATCH_ENTRIES);
  });

  it("待发队列溢出时只计数，并在下一批附一条丢弃汇总", async () => {
    const send = vi.fn((_entries: FrontendLogEntry[]) => new Promise<void>(() => {}));
    const { forwarder } = setup(send);
    forwarder.enqueue(WARN, "first");
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(1);

    const extra = 5;
    for (let i = 0; i < FRONTEND_LOG_MAX_PENDING_ENTRIES + extra; i += 1) {
      forwarder.enqueue(WARN, `q${i}`);
    }
    expect(forwarder.pendingCount()).toBe(FRONTEND_LOG_MAX_PENDING_ENTRIES);
    expect(forwarder.stats().droppedEntries).toBe(extra);
  });

  it("截断超长消息到常量长度", async () => {
    const { forwarder, send } = setup();
    forwarder.enqueue(ERROR, "撤".repeat(FRONTEND_LOG_MAX_MESSAGE_CHARS + 10));
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    const [entry] = send.mock.calls[0][0];
    expect(Array.from(entry.message)).toHaveLength(
      FRONTEND_LOG_MAX_MESSAGE_CHARS + FRONTEND_LOG_TRUNCATION_SUFFIX.length,
    );
    expect(truncateLogMessage("short")).toBe("short");
  });

  it("发送失败静默计数，不抛出也不阻塞后续发送", async () => {
    const send = vi.fn((_entries: FrontendLogEntry[]) => Promise.reject(new Error("host down")));
    const { forwarder } = setup(send);
    forwarder.enqueue(ERROR, "x");
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(forwarder.stats().failedBatches).toBe(1);

    forwarder.enqueue(ERROR, "y");
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(2);
    expect(forwarder.stats().failedBatches).toBe(2);
  });

  it("send 同步抛错也只计数", async () => {
    const send = vi.fn((_entries: FrontendLogEntry[]): Promise<void> => {
      throw new Error("sync boom");
    });
    const { forwarder } = setup(send);
    forwarder.enqueue(WARN, "x");
    expect(() => forwarder.flushNow()).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(forwarder.stats().failedBatches).toBe(1);
  });

  it("发送过程中同步回灌的日志被丢弃，不会递归转发", async () => {
    const holder: { forwarder?: ReturnType<typeof createFrontendLogForwarder> } = {};
    const send = vi.fn((_entries: FrontendLogEntry[]) => {
      holder.forwarder?.enqueue(ERROR, "forward failed");
      return Promise.reject(new Error("host down"));
    });
    const forwarder = createFrontendLogForwarder({ send });
    holder.forwarder = forwarder;
    forwarder.enqueue(WARN, "x");
    forwarder.flushNow();
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_FLUSH_INTERVAL_MS * 5);
    expect(forwarder.pendingCount()).toBe(0);
    expect(forwarder.stats().droppedEntries).toBe(1);
    expect(forwarder.stats().failedBatches).toBeGreaterThanOrEqual(1);
    const messages = send.mock.calls.flatMap((call) => call[0]).map((e) => e.message);
    expect(messages).not.toContain("forward failed");
  });

  it("flushNow 忽略节流立即发送，空队列不发送", async () => {
    const { forwarder, send } = setup();
    forwarder.flushNow();
    expect(send).not.toHaveBeenCalled();
    forwarder.enqueue(WARN, "a");
    forwarder.flushNow();
    forwarder.enqueue(WARN, "b");
    forwarder.flushNow();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("丢弃汇总行带丢弃条数", async () => {
    let resolveFirst: () => void = () => {};
    const send = vi
      .fn((_entries: FrontendLogEntry[]) => Promise.resolve())
      .mockImplementationOnce(() => new Promise<void>((r) => (resolveFirst = r)));
    const { forwarder } = setup(send);
    forwarder.enqueue(WARN, "first");
    forwarder.flushNow();
    for (let i = 0; i < FRONTEND_LOG_MAX_PENDING_ENTRIES + 2; i += 1) {
      forwarder.enqueue(WARN, `q${i}`);
    }
    resolveFirst();
    await vi.advanceTimersByTimeAsync(FRONTEND_LOG_MIN_SEND_INTERVAL_MS * 10);
    const all = send.mock.calls.flatMap((call) => call[0]);
    expect(all.some((e) => e.message === `${FRONTEND_LOG_DROPPED_PREFIX} 2`)).toBe(true);
  });
});
