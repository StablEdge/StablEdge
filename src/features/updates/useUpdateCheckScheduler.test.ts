import { describe, expect, it } from "vitest";

import {
  getNextUpdateDelay,
  UPDATE_INTERVAL_MS,
  UPDATE_JITTER_MS,
} from "./useUpdateCheckScheduler";

describe("getNextUpdateDelay", () => {
  it("产生 24 小时 ±30 分钟的边界值", () => {
    expect(getNextUpdateDelay(() => 0)).toBe(UPDATE_INTERVAL_MS - UPDATE_JITTER_MS);
    expect(getNextUpdateDelay(() => 0.5)).toBe(UPDATE_INTERVAL_MS);
    expect(getNextUpdateDelay(() => 1)).toBe(UPDATE_INTERVAL_MS + UPDATE_JITTER_MS);
  });
});
