import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PATH_KIND_CACHE_MAX_ENTRIES,
  PATH_KIND_MISSING_TTL_MS,
} from "../../features/chat/markdown-links/constants";
import {
  cachedPathKind,
  loadPathKind,
  pathKindCacheSizeForTest,
  resetPathKindCacheForTest,
} from "./pathKind";

const invokeCmd = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ is_file: true })));

vi.mock("../../platform/invoke", () => ({ invokeCmd }));

const START = new Date("2026-11-13T08:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  resetPathKindCacheForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pathKind cache", () => {
  it("caps cached paths and evicts the least recently used one", async () => {
    const paths = Array.from({ length: PATH_KIND_CACHE_MAX_ENTRIES + 1 }, (_, i) => `D:/p/${i}`);
    for (const path of paths.slice(0, -1)) await loadPathKind(path);
    expect(cachedPathKind(paths[0])).toBe("file");
    await loadPathKind(paths[paths.length - 1]);

    expect(pathKindCacheSizeForTest()).toBe(PATH_KIND_CACHE_MAX_ENTRIES);
    expect(cachedPathKind(paths[0])).toBe("file");
    expect(cachedPathKind(paths[1])).toBeUndefined();
  });

  it("deletes an expired entry when it is read and stats again", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("missing"));
    await expect(loadPathKind("D:/later.txt")).resolves.toBe("missing");
    vi.setSystemTime(new Date(START.getTime() + PATH_KIND_MISSING_TTL_MS));

    expect(cachedPathKind("D:/later.txt")).toBeUndefined();
    expect(pathKindCacheSizeForTest()).toBe(0);
    await expect(loadPathKind("D:/later.txt")).resolves.toBe("file");
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });
});
