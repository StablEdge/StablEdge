import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetSiteFaviconCacheForTests,
  cachedSiteFavicon,
  loadSiteFavicon,
  SITE_FAVICON_FAILURE_TTL_MS,
  siteFaviconCacheSizeForTest,
} from "./siteFavicon";
import { SITE_FAVICON_CACHE_MAX_ENTRIES } from "../../features/chat/markdown-links/constants";

const fetchBrowserFavicon = vi.hoisted(() => vi.fn(async (_url: string) => null as string | null));

vi.mock("../../stores/browserTabManager", () => ({ fetchBrowserFavicon }));

const ORIGIN = "https://www.sciencedirect.com";
const ICON = "data:image/png;base64,AAAA";
const START = new Date("2026-10-26T08:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  __resetSiteFaviconCacheForTests();
});

afterEach(() => {
  fetchBrowserFavicon.mockReset();
  vi.useRealTimers();
});

function advance(ms: number): void {
  vi.setSystemTime(new Date(Date.now() + ms));
}

describe("siteFavicon cache", () => {
  it("keeps a failure cached until the ttl expires", async () => {
    await expect(loadSiteFavicon(ORIGIN)).resolves.toBeNull();
    expect(cachedSiteFavicon(ORIGIN)).toBeNull();

    advance(SITE_FAVICON_FAILURE_TTL_MS - 1);
    await loadSiteFavicon(ORIGIN);
    expect(fetchBrowserFavicon).toHaveBeenCalledTimes(1);
  });

  it("retries an expired failure and keeps the recovered icon", async () => {
    await loadSiteFavicon(ORIGIN);
    advance(SITE_FAVICON_FAILURE_TTL_MS);
    expect(cachedSiteFavicon(ORIGIN)).toBeUndefined();

    fetchBrowserFavicon.mockResolvedValueOnce(ICON);
    await expect(loadSiteFavicon(ORIGIN)).resolves.toBe(ICON);
    expect(fetchBrowserFavicon).toHaveBeenCalledTimes(2);
    expect(cachedSiteFavicon(ORIGIN)).toBe(ICON);
  });

  it("never expires a fetched icon", async () => {
    fetchBrowserFavicon.mockResolvedValueOnce(ICON);
    await loadSiteFavicon(ORIGIN);
    advance(SITE_FAVICON_FAILURE_TTL_MS * 10);

    expect(cachedSiteFavicon(ORIGIN)).toBe(ICON);
    await expect(loadSiteFavicon(ORIGIN)).resolves.toBe(ICON);
    expect(fetchBrowserFavicon).toHaveBeenCalledTimes(1);
  });

  it("caps cached origins and evicts the least recently used one", async () => {
    fetchBrowserFavicon.mockResolvedValue(ICON);
    const origins = Array.from(
      { length: SITE_FAVICON_CACHE_MAX_ENTRIES + 1 },
      (_, i) => `https://site${i}.example`,
    );
    await loadSiteFavicon(origins[0]);
    for (const origin of origins.slice(1, -1)) await loadSiteFavicon(origin);
    // 重新访问最早的 origin，把它标成最近使用；淘汰的应是第二个。
    expect(cachedSiteFavicon(origins[0])).toBe(ICON);
    await loadSiteFavicon(origins[origins.length - 1]);

    expect(siteFaviconCacheSizeForTest()).toBe(SITE_FAVICON_CACHE_MAX_ENTRIES);
    expect(cachedSiteFavicon(origins[0])).toBe(ICON);
    expect(cachedSiteFavicon(origins[1])).toBeUndefined();
  });

  it("drops an expired failure when it is read", async () => {
    await loadSiteFavicon(ORIGIN);
    expect(siteFaviconCacheSizeForTest()).toBe(1);
    advance(SITE_FAVICON_FAILURE_TTL_MS);
    expect(cachedSiteFavicon(ORIGIN)).toBeUndefined();
    expect(siteFaviconCacheSizeForTest()).toBe(0);
  });

  it("shares one in-flight request per origin", async () => {
    await Promise.all([loadSiteFavicon(ORIGIN), loadSiteFavicon(ORIGIN)]);
    expect(fetchBrowserFavicon).toHaveBeenCalledTimes(1);
    expect(fetchBrowserFavicon).toHaveBeenCalledWith(`${ORIGIN}/`);
  });
});
