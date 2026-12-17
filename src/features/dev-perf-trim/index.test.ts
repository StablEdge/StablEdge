import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_PERF_TRIM_INTERVAL_MS } from "./constants";
import { installDevPerfTrim } from "./index";

describe("installDevPerfTrim", () => {
  beforeEach(() => {
    // 只假定时器：默认还会替换 performance，measure 就不再真正入缓冲。
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("DEV 下按间隔调用 performance.clearMeasures，停止后不再调用", () => {
    const clear = vi.spyOn(performance, "clearMeasures");
    const stop = installDevPerfTrim(true);
    expect(stop).toBeTypeOf("function");

    vi.advanceTimersByTime(DEV_PERF_TRIM_INTERVAL_MS - 1);
    expect(clear).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(clear).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DEV_PERF_TRIM_INTERVAL_MS);
    expect(clear).toHaveBeenCalledTimes(2);

    stop?.();
    vi.advanceTimersByTime(DEV_PERF_TRIM_INTERVAL_MS * 3);
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it("DEV 下清掉的是已累积的 measure 条目", () => {
    const stop = installDevPerfTrim(true);
    performance.measure("dev-perf-trim-probe");
    expect(performance.getEntriesByType("measure").length).toBeGreaterThan(0);

    vi.advanceTimersByTime(DEV_PERF_TRIM_INTERVAL_MS);
    expect(performance.getEntriesByType("measure")).toHaveLength(0);
    stop?.();
  });

  it("非 DEV 不挂定时器", () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const clear = vi.spyOn(performance, "clearMeasures");

    expect(installDevPerfTrim(false)).toBeNull();
    vi.advanceTimersByTime(DEV_PERF_TRIM_INTERVAL_MS * 3);
    expect(interval).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});
