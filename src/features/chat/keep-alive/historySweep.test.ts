import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";

const store = vi.hoisted(() => ({
  segmentsByThread: {} as Record<string, ChatSegment[]>,
  releaseThreadHistory: vi.fn(),
}));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: { getState: () => store, setState: vi.fn() },
}));

import { markThreadHydrated, resetThreadHydration } from "../../../stores/chatHydrationGate";
import {
  holdThreadHistory,
  isThreadHistoryManaged,
  resetThreadHistoryHoldsForTest,
  THREAD_HISTORY_RELEASE_DELAY_MS,
  THREAD_HISTORY_RELEASE_MAX_ATTEMPTS,
} from "./historyRelease";
import {
  startThreadHistorySweep,
  sweepThreadHistories,
  THREAD_HISTORY_SWEEP_INTERVAL_MS,
} from "./historySweep";

function seg(id: string): ChatSegment {
  return { id, threadId: "t", turnId: "turn", seqNo: 1, role: "user", segType: "user" } as never;
}

function seedHydrated(threadId: string) {
  store.segmentsByThread[threadId] = [seg(`${threadId}-1`)];
  markThreadHydrated(threadId, 1);
}

beforeEach(() => {
  vi.useFakeTimers();
  resetThreadHydration();
  store.segmentsByThread = {};
  store.releaseThreadHistory.mockReset();
  store.releaseThreadHistory.mockImplementation(async (threadId: string) => {
    delete store.segmentsByThread[threadId];
    return "released";
  });
});

afterEach(() => {
  resetThreadHistoryHoldsForTest();
  vi.useRealTimers();
});

describe("全量历史周期清扫", () => {
  let stop: () => void = () => undefined;
  beforeEach(() => {
    stop = startThreadHistorySweep(isThreadHistoryManaged);
  });
  afterEach(() => stop());

  it("没人占用、整整一个间隔没被写过的后台水合对话被释放", async () => {
    seedHydrated("bg");
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).not.toHaveBeenCalled();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).toHaveBeenCalledWith("bg", expect.any(Function));
  });

  it("仅贴底的大窗口可降级；再次上滚时连在途回收也失效", async () => {
    stop();
    let atTail = true;
    stop = startThreadHistorySweep(
      () => true,
      (id) => atTail && id === "long",
    );
    for (const id of ["long", "reading"]) {
      seedHydrated(id);
      store.segmentsByThread[id] = Array.from({ length: 1000 }, (_, i) => seg(String(i)));
    }
    store.releaseThreadHistory.mockImplementation(
      async (_id: string, canRelease: () => boolean) => {
        expect(canRelease()).toBe(true);
        atTail = false;
        expect(canRelease()).toBe(false);
        return "skipped";
      },
    );
    await sweepThreadHistories();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).toHaveBeenCalledTimes(1);
    expect(store.releaseThreadHistory).toHaveBeenCalledWith("long", expect.any(Function));
  });

  it("间隔内段被改写过（有人在用）不释放", async () => {
    seedHydrated("busy-writer");
    await sweepThreadHistories();
    store.segmentsByThread["busy-writer"] = [seg("a"), seg("b")];
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).not.toHaveBeenCalled();
  });

  it("视图占用中、已安排延时释放、未放行保存的都不动", async () => {
    seedHydrated("held");
    const unhold = holdThreadHistory("held");
    store.segmentsByThread.cold = [seg("c")];
    await sweepThreadHistories();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).not.toHaveBeenCalled();

    unhold();
    await sweepThreadHistories();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).not.toHaveBeenCalled();
  });

  it("busy 不计次、不放弃，下一轮继续试", async () => {
    seedHydrated("streaming");
    store.releaseThreadHistory.mockResolvedValue("busy");
    const rounds = THREAD_HISTORY_RELEASE_MAX_ATTEMPTS + 5;
    for (let i = 0; i < rounds + 1; i += 1) await sweepThreadHistories();
    expect(store.releaseThreadHistory).toHaveBeenCalledTimes(rounds);
  });

  it("释放出错当 busy 处理，不打断本轮其余对话", async () => {
    seedHydrated("broken");
    seedHydrated("fine");
    store.releaseThreadHistory.mockImplementation(async (threadId: string) => {
      if (threadId === "broken") throw new Error("ipc");
      return "released";
    });
    await sweepThreadHistories();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).toHaveBeenCalledWith("fine", expect.any(Function));
  });

  it("延时释放重试到上限放弃后，由清扫接手", async () => {
    seedHydrated("gave-up");
    store.releaseThreadHistory.mockResolvedValue("busy");
    holdThreadHistory("gave-up")();
    await vi.advanceTimersByTimeAsync(
      THREAD_HISTORY_RELEASE_DELAY_MS * THREAD_HISTORY_RELEASE_MAX_ATTEMPTS,
    );
    expect(isThreadHistoryManaged("gave-up")).toBe(false);
    store.releaseThreadHistory.mockClear();
    store.releaseThreadHistory.mockResolvedValue("released");

    await sweepThreadHistories();
    await sweepThreadHistories();
    expect(store.releaseThreadHistory).toHaveBeenCalledWith("gave-up", expect.any(Function));
  });

  it("定时器按间隔触发；最后一个使用方停止后不再清扫", async () => {
    seedHydrated("timer");
    await vi.advanceTimersByTimeAsync(THREAD_HISTORY_SWEEP_INTERVAL_MS * 2);
    expect(store.releaseThreadHistory).toHaveBeenCalledWith("timer", expect.any(Function));

    stop();
    seedHydrated("after-stop");
    await vi.advanceTimersByTimeAsync(THREAD_HISTORY_SWEEP_INTERVAL_MS * 3);
    expect(store.releaseThreadHistory).not.toHaveBeenCalledWith("after-stop", expect.any(Function));
  });
});
