import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const releaseMock = vi.hoisted(() => vi.fn());
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ releaseThreadHistory: releaseMock }), setState: vi.fn() },
}));

import {
  holdThreadHistory,
  resetThreadHistoryHoldsForTest,
  THREAD_HISTORY_RELEASE_DELAY_MS,
  THREAD_HISTORY_RELEASE_MAX_ATTEMPTS,
} from "./historyRelease";

async function elapse(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  releaseMock.mockReset();
  releaseMock.mockResolvedValue("released");
});

afterEach(() => {
  resetThreadHistoryHoldsForTest();
  vi.useRealTimers();
});

describe("thread history holds", () => {
  it("最后一个占用解除后延时释放", async () => {
    const a = holdThreadHistory("t");
    const b = holdThreadHistory("t");
    a();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS);
    expect(releaseMock).not.toHaveBeenCalled();

    b();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS - 1);
    expect(releaseMock).not.toHaveBeenCalled();
    await elapse(1);
    expect(releaseMock).toHaveBeenCalledWith("t", expect.any(Function));
  });

  it("延时内重新占用则取消释放", async () => {
    holdThreadHistory("t")();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS / 2);
    const again = holdThreadHistory("t");
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS);
    expect(releaseMock).not.toHaveBeenCalled();
    again();
  });

  it("同一个解除函数调用多次只算一次", async () => {
    const a = holdThreadHistory("t");
    holdThreadHistory("t");
    a();
    a();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS);
    expect(releaseMock).not.toHaveBeenCalled();
  });

  it("暂时不能释放时按间隔重试，有上限", async () => {
    releaseMock.mockResolvedValue("busy");
    holdThreadHistory("t")();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS * (THREAD_HISTORY_RELEASE_MAX_ATTEMPTS + 3));
    expect(releaseMock).toHaveBeenCalledTimes(THREAD_HISTORY_RELEASE_MAX_ATTEMPTS);
  });

  it("不需要释放时不再重试", async () => {
    releaseMock.mockResolvedValue("skipped");
    holdThreadHistory("t")();
    await elapse(THREAD_HISTORY_RELEASE_DELAY_MS * 3);
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
