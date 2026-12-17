import { describe, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ getLocale: () => "zh-CN" }));

import { formatMessageTime, formatShortTime, parseHostTime } from "./formatShortTime";

/** 2026-11-05（周四）14:30 本地时间。 */
const NOW = new Date(2026, 10, 5, 14, 30);
const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000));

describe("formatShortTime（打磨 11-08 三档）", () => {
  it("today → 「今天 时:分」", () => {
    const at = new Date(2026, 10, 5, 9, 7);
    expect(formatShortTime(seconds(at), NOW, "zh-CN")).toBe("今天 09:07");
    expect(formatShortTime(seconds(at), NOW, "en-US")).toBe(
      `Today ${new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit" }).format(at)}`,
    );
  });

  it("within the past 7 days → weekday", () => {
    expect(formatShortTime(seconds(new Date(2026, 10, 4, 23, 59)), NOW, "zh-CN")).toBe("周三");
    expect(formatShortTime(seconds(new Date(2026, 9, 30, 8, 0)), NOW, "zh-CN")).toBe("周五");
    expect(formatShortTime(seconds(new Date(2026, 9, 30, 8, 0)), NOW, "en-US")).toBe("Fri");
  });

  it("earlier this year → 「11月6日」; previous years add the year", () => {
    const thisYear = new Date(2026, 2, 9, 8, 0);
    const lastYear = new Date(2025, 11, 31, 8, 0);
    expect(formatShortTime(seconds(new Date(2026, 9, 29, 8, 0)), NOW, "zh-CN")).toBe("10月29日");
    expect(formatShortTime(seconds(thisYear), NOW, "zh-CN")).toBe("3月9日");
    expect(formatShortTime(seconds(lastYear), NOW, "zh-CN")).toBe("2025年12月31日");
    expect(formatShortTime(seconds(thisYear), NOW, "en-US")).toBe("Mar 9");
  });

  it("accepts ISO strings and numbers, returns null for empty / unparseable input", () => {
    expect(formatShortTime(new Date(2026, 10, 5, 10, 0).toISOString(), NOW, "zh-CN")).toBe(
      "今天 10:00",
    );
    expect(formatShortTime(Number(seconds(new Date(2026, 10, 5, 11, 5))), NOW, "zh-CN")).toBe(
      "今天 11:05",
    );
    expect(formatShortTime(null, NOW)).toBeNull();
    expect(formatShortTime("", NOW)).toBeNull();
    expect(formatShortTime("not-a-date", NOW)).toBeNull();
    expect(parseHostTime(undefined)).toBeNull();
  });

  it("uses the current UI locale by default", () => {
    const at = new Date(2026, 10, 4, 12, 0);
    expect(formatShortTime(seconds(at), NOW)).toBe("周三");
  });
});

describe("formatMessageTime withTime（分隔条、截止时间）", () => {
  it("adds hour:minute to the weekday / date tiers, never seconds", () => {
    const opts = { now: NOW, locale: "zh-CN", withTime: true };
    expect(formatMessageTime(new Date(2026, 10, 5, 9, 7), opts)).toBe("今天 09:07");
    expect(formatMessageTime(new Date(2026, 10, 3, 9, 7), opts)).toBe("周二 09:07");
    expect(formatMessageTime(new Date(2026, 10, 10, 12, 0), opts)).toBe("11月10日 12:00");
    expect(formatMessageTime(new Date(2027, 0, 2, 12, 0), opts)).toBe("2027年1月2日 12:00");
  });
});
