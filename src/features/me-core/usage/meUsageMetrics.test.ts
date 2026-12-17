import { describe, expect, it } from "vitest";
import { formatUsageHitRate, formatUsageTokens } from "./meUsageFormat";
import {
  EMPTY_USAGE_METRICS,
  addDecimalStrings,
  sumUsageMetrics,
  usageHitRate,
  usageMetricsOf,
} from "./meUsageMetrics";

describe("usageMetricsOf", () => {
  it("input = total - output, successful calls only, hit-rate fields passed through", () => {
    const metrics = usageMetricsOf({
      key: { day: "2026-12-15" },
      calls: 5,
      errors: 1,
      unpriced_calls: 0,
      total_tokens: 24698,
      input_tokens: 250,
      output_tokens: 4,
      cache_read_input_tokens: 24448,
      cache_basis_tokens: 24694,
      cache_reported_calls: 4,
      amounts: [
        { currency: "CNY", amount: "0" },
        { currency: "USD", amount: "0.002" },
      ],
    });
    expect(metrics).toMatchObject({
      calls: 4,
      errors: 1,
      tokens: 24698,
      input: 24694,
      output: 4,
      cacheRead: 24448,
      cacheBasis: 24694,
      cacheReportedCalls: 4,
      amounts: [{ currency: "USD", amount: "0.002" }],
    });
  });

  it("old wheels without the new fields: tokens from input + output, no hit rate", () => {
    const metrics = usageMetricsOf({
      key: {},
      calls: 1,
      errors: 0,
      unpriced_calls: 1,
      input_tokens: 30,
      output_tokens: 10,
    });
    expect(metrics).toMatchObject({ tokens: 40, input: 30, cacheReportedCalls: 0 });
    expect(usageHitRate(metrics)).toBeNull();
  });

  it("hit-rate numerator only counts reporting calls when MH sends it", () => {
    // p006 12-15：旧行带缓存读但没标上报，全部行的缓存读会把命中率顶到 100%。
    const group = {
      key: {},
      calls: 111,
      errors: 0,
      unpriced_calls: 0,
      cache_read_input_tokens: 861681,
      cache_reported_calls: 8,
      cache_basis_tokens: 177026,
    };
    expect(usageHitRate(usageMetricsOf(group))).toBe(1);
    const fixed = usageMetricsOf({ ...group, cache_read_reported_tokens: 140141 });
    expect(fixed.cacheRead).toBe(140141);
    expect(usageHitRate(fixed)).toBeCloseTo(0.7916, 3);
  });
});

describe("usageHitRate", () => {
  it("is cache_read / cache_basis_tokens, null when nothing reported", () => {
    expect(
      usageHitRate({
        ...EMPTY_USAGE_METRICS,
        cacheRead: 68,
        cacheBasis: 100,
        cacheReportedCalls: 2,
      }),
    ).toBeCloseTo(0.68);
    expect(usageHitRate({ ...EMPTY_USAGE_METRICS, cacheReportedCalls: 2 })).toBeNull();
    expect(usageHitRate({ ...EMPTY_USAGE_METRICS, cacheRead: 5, cacheBasis: 10 })).toBeNull();
  });
});

describe("addDecimalStrings / sumUsageMetrics", () => {
  it("adds decimal strings without float drift", () => {
    expect(addDecimalStrings("0.1", "0.2")).toBe("0.3");
    expect(addDecimalStrings("1.005", "2")).toBe("3.005");
    expect(addDecimalStrings("0.0001", "0.0009")).toBe("0.001");
    expect(addDecimalStrings("5", "-7.5")).toBe("-2.5");
  });

  it("sums every dimension and merges amounts by currency", () => {
    const total = sumUsageMetrics([
      {
        ...EMPTY_USAGE_METRICS,
        calls: 2,
        input: 10,
        amounts: [{ currency: "CNY", amount: "0.1" }],
      },
      {
        ...EMPTY_USAGE_METRICS,
        calls: 3,
        errors: 1,
        input: 5,
        amounts: [
          { currency: "CNY", amount: "0.2" },
          { currency: "USD", amount: "1" },
        ],
      },
    ]);
    expect(total).toMatchObject({
      calls: 5,
      errors: 1,
      input: 15,
      amounts: [
        { currency: "CNY", amount: "0.3" },
        { currency: "USD", amount: "1" },
      ],
    });
  });
});

describe("format", () => {
  it("abbreviates tokens like the mock", () => {
    expect(formatUsageTokens(540600, "zh-CN")).toBe("540.6K");
    expect(formatUsageTokens(182_400_000, "en-US")).toBe("182.4M");
    expect(formatUsageTokens(397, "zh-CN")).toBe("397");
  });

  it("writes hit rate as a whole percent, <1% for tiny rates", () => {
    expect(formatUsageHitRate(0.68, "en-US")).toBe("68%");
    expect(formatUsageHitRate(0.004, "en-US")).toBe("<1%");
    expect(formatUsageHitRate(0, "en-US")).toBe("0%");
  });
});
