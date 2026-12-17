// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirStatsCache, type DirStats } from "./dirStatsCache";
import { useDirStats } from "./useDirStats";

vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn() } }));

const focus = vi.hoisted(() => ({ listener: null as ((focused: boolean) => void) | null }));
vi.mock("../../../platform/windowFocus", () => ({
  subscribeWindowFocus: vi.fn(async (listener: (focused: boolean) => void) => {
    focus.listener = listener;
    return () => {
      focus.listener = null;
    };
  }),
}));

const INTERVAL = 60_000;
const STATS: DirStats = { fileCount: 7, totalBytes: 1024, truncated: false };

describe("useDirStats", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("频繁刷新只在冷却结束后统计一次，期间显示旧值", async () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    const { result, rerender } = renderHook(({ key }) => useDirStats("D:/proj", key, cache), {
      initialProps: { key: 0 },
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ stats: STATS, loading: false });
    expect(fetcher).toHaveBeenCalledTimes(1);

    for (let key = 1; key <= 20; key += 1) {
      rerender({ key });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(INTERVAL / 40);
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.stats).toEqual(STATS);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(INTERVAL);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("窗口失焦时不统计，重新聚焦后补一次", async () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    const { result } = renderHook(() => useDirStats("D:/blurred", 0, cache));
    act(() => {
      focus.listener?.(false);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    });
    expect(fetcher).not.toHaveBeenCalled();

    act(() => {
      focus.listener?.(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ stats: STATS, loading: false });
  });

  it("没有项目时不统计", () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    const { result } = renderHook(() => useDirStats(null, 0, cache));
    expect(result.current).toEqual({ stats: null, loading: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("卸载后不再发起统计", async () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    await cache.request("D:/proj");
    const { unmount, rerender } = renderHook(({ key }) => useDirStats("D:/proj", key, cache), {
      initialProps: { key: 0 },
    });
    rerender({ key: 1 });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
