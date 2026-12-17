import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES, type AppLocale } from "./constants";
import { formatDateTime, formatList } from "./formatters";

/** 固定时刻，避免时区漂移影响断言结构（本地时区一致即可）。 */
const SAMPLE = new Date(2026, 6, 16, 16, 27, 59);

describe("formatDateTime", () => {
  it("includes year/month/day/time for every supported locale", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const text = formatDateTime(SAMPLE, locale);
      expect(text.length).toBeGreaterThan(8);
      // 年份：公历 2026，或泰历 2569；阿拉伯/孟加拉等可能用本地数字字形
      expect(text).toMatch(/2026|2569|٢٠٢٦|২০২৬/);
      expect(text).toMatch(/16|١٦|১৬/);
      expect(text).toMatch(/27|٢٧|২৭/);
    }
  });

  it("uses locale-specific field order", () => {
    const zh = formatDateTime(SAMPLE, "zh-CN");
    const en = formatDateTime(SAMPLE, "en-US");
    const de = formatDateTime(SAMPLE, "de-DE");

    // zh-CN: YMD；en-US: MDY；de-DE: DMY
    expect(zh.indexOf("2026")).toBeLessThan(zh.indexOf("16"));
    expect(en.indexOf("16")).toBeLessThan(en.indexOf("2026"));
    expect(de.indexOf("16")).toBeLessThan(de.indexOf("2026"));
  });

  it("accepts epoch millis", () => {
    const locale: AppLocale = "zh-CN";
    expect(formatDateTime(SAMPLE.getTime(), locale)).toBe(formatDateTime(SAMPLE, locale));
  });
});

describe("formatList", () => {
  it("zh-CN 用顿号、en-US 用逗号，不加连接词", () => {
    expect(formatList(["甲", "乙", "丙"], "zh-CN")).toBe("甲、乙、丙");
    expect(formatList(["a", "b", "c"], "en-US")).toBe("a, b, c");
  });

  it("空列表和单项原样返回，每种界面语言都能格式化", () => {
    expect(formatList([], "zh-CN")).toBe("");
    expect(formatList(["only"], "en-US")).toBe("only");
    for (const locale of SUPPORTED_LOCALES) {
      expect(formatList(["x", "y"], locale)).toMatch(/x.+y/);
    }
  });
});
