import { describe, expect, it, vi } from "vitest";
import { invokeCmd } from "../../../platform/invoke";
import { createDirStatsCache, type DirStats } from "./dirStatsCache";

vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

const INTERVAL = 1_000;
const STATS: DirStats = { fileCount: 3, totalBytes: 42, truncated: false };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createDirStatsCache", () => {
  it("同一路径在途时复用同一次统计", async () => {
    const pending = deferred<DirStats>();
    const fetcher = vi.fn(() => pending.promise);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    const first = cache.request("D:/p");
    const second = cache.request("D:/p");
    expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(STATS);
    await expect(first).resolves.toEqual(STATS);
    await expect(second).resolves.toEqual(STATS);
  });

  it("冷却期内直接给缓存，冷却后才重新统计", async () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    await cache.request("D:/p");
    const settled = Date.now();
    await cache.request("D:/p", settled + INTERVAL / 2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.msUntilStale("D:/p", settled)).toBeGreaterThan(0);
    await cache.request("D:/p", settled + INTERVAL * 2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("不同路径互不影响", async () => {
    const fetcher = vi.fn(async () => STATS);
    const cache = createDirStatsCache(fetcher, INTERVAL);
    await cache.request("D:/a");
    await cache.request("D:/b");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("失败也进入冷却，保留上次成功的结果", async () => {
    const fetcher = vi
      .fn<(path: string) => Promise<DirStats>>()
      .mockResolvedValueOnce(STATS)
      .mockRejectedValueOnce(new Error("io"));
    const cache = createDirStatsCache(fetcher, INTERVAL);
    await cache.request("D:/p");
    await expect(cache.request("D:/p", Date.now() + INTERVAL * 2)).rejects.toThrow("io");
    expect(cache.peek("D:/p")).toEqual(STATS);
    expect(cache.msUntilStale("D:/p")).toBeGreaterThan(0);
  });

  it("从未统计过的路径可以立即发起", () => {
    const cache = createDirStatsCache(
      vi.fn(async () => STATS),
      INTERVAL,
    );
    expect(cache.msUntilStale("D:/new")).toBe(0);
    expect(cache.peek("D:/new")).toBeUndefined();
  });

  it("默认取数把宿主的 truncated 原样带出来", async () => {
    vi.mocked(invokeCmd).mockResolvedValueOnce({
      total_bytes: 9,
      file_count: 5,
      truncated: true,
    });
    const cache = createDirStatsCache(undefined, INTERVAL);
    await expect(cache.request("D:/big")).resolves.toEqual({
      fileCount: 5,
      totalBytes: 9,
      truncated: true,
    });
  });
});
