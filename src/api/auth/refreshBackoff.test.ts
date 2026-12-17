import { describe, expect, it } from "vitest";
import { initialRefreshDelayMs, nextRefreshDelayMs, MIN_REFRESH_MS } from "./refreshBackoff";

const NOW = 1_700_000_000_000;

describe("initialRefreshDelayMs", () => {
  it("fires five minutes before expiry", () => {
    expect(initialRefreshDelayMs(NOW + 60 * 60_000, NOW)).toBe(55 * 60_000);
  });

  it("never schedules sooner than the floor, even past expiry", () => {
    expect(initialRefreshDelayMs(NOW + 10_000, NOW)).toBe(MIN_REFRESH_MS);
    expect(initialRefreshDelayMs(NOW - 60_000, NOW)).toBe(MIN_REFRESH_MS);
  });
});

describe("nextRefreshDelayMs", () => {
  it("walks the backoff ladder once the token has expired", () => {
    const expired = NOW - 1;
    expect(nextRefreshDelayMs(0, expired, NOW)).toBe(30_000);
    expect(nextRefreshDelayMs(1, expired, NOW)).toBe(60_000);
    expect(nextRefreshDelayMs(2, expired, NOW)).toBe(120_000);
    expect(nextRefreshDelayMs(3, expired, NOW)).toBe(300_000);
  });

  it("stays on the last rung instead of falling off the ladder", () => {
    expect(nextRefreshDelayMs(9, NOW - 1, NOW)).toBe(300_000);
  });

  it("retries before expiry rather than after it", () => {
    // 剩 2 分钟、退避基数 5 分钟：必须压到过期前，否则白留一段请求会 401 的空窗。
    expect(nextRefreshDelayMs(3, NOW + 120_000, NOW)).toBe(115_000);
  });

  it("keeps the floor when the remaining window is tiny", () => {
    expect(nextRefreshDelayMs(0, NOW + 3_000, NOW)).toBe(MIN_REFRESH_MS);
  });
});
