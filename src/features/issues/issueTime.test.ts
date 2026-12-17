import { describe, expect, it } from "vitest";
import { calendarDayDiff, describeCreated, describeDue, dueTone } from "./issueTime";

/** 本地时区构造时间，测试不依赖运行机器的时区。 */
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 2, 10, 30);

describe("describeDue", () => {
  it("空值显示未定", () => {
    expect(describeDue(null, NOW)).toEqual({ kind: "none" });
  });

  it("今天带时分", () => {
    expect(describeDue(at(2026, 11, 2, 18, 0), NOW)).toEqual({ kind: "today", time: "18:00" });
  });

  it("今天早些时候已过点仍算今天", () => {
    expect(describeDue(at(2026, 11, 2, 0, 5), NOW)).toEqual({ kind: "today", time: "00:05" });
  });

  it("明天带时分（跨过午夜即算明天）", () => {
    expect(describeDue(at(2026, 11, 3, 9, 0), NOW)).toEqual({ kind: "tomorrow", time: "09:00" });
    expect(describeDue(at(2026, 11, 3, 0, 1), at(2026, 11, 2, 23, 59))).toEqual({
      kind: "tomorrow",
      time: "00:01",
    });
  });

  it("2~6 天写 N 天后，7 天起写日期", () => {
    expect(describeDue(at(2026, 11, 4), NOW)).toEqual({ kind: "inDays", days: 2 });
    expect(describeDue(at(2026, 11, 8), NOW)).toEqual({ kind: "inDays", days: 6 });
    expect(describeDue(at(2026, 11, 9), NOW)).toEqual({ kind: "date", text: "11-09" });
  });

  it("过去写已逾期 N 天", () => {
    expect(describeDue(at(2026, 11, 1, 23, 0), NOW)).toEqual({ kind: "overdue", days: 1 });
    expect(describeDue(at(2026, 10, 31), NOW)).toEqual({ kind: "overdue", days: 2 });
  });

  it("跨年写完整日期，跨年的相对档位仍按日差算", () => {
    expect(describeDue(at(2027, 1, 15), NOW)).toEqual({ kind: "date", text: "2027-01-15" });
    const newYearEve = at(2026, 12, 31, 20, 0);
    expect(describeDue(at(2027, 1, 1, 9, 0), newYearEve)).toEqual({
      kind: "tomorrow",
      time: "09:00",
    });
    expect(describeDue(at(2027, 1, 3), newYearEve)).toEqual({ kind: "inDays", days: 3 });
  });
});

describe("describeCreated", () => {
  it("今天 / 昨天 / 同年日期 / 跨年日期", () => {
    expect(describeCreated(at(2026, 11, 2, 9, 7), NOW)).toEqual({ kind: "today", time: "09:07" });
    expect(describeCreated(at(2026, 11, 1, 22, 0), NOW)).toEqual({ kind: "yesterday" });
    expect(describeCreated(at(2026, 10, 30), NOW)).toEqual({ kind: "date", text: "10-30" });
    expect(describeCreated(at(2025, 12, 30), NOW)).toEqual({ kind: "date", text: "2025-12-30" });
  });
});

describe("dueTone", () => {
  it("未结束的今天截止与逾期标红，其余灰", () => {
    expect(dueTone(at(2026, 11, 2, 18), false, NOW)).toBe("urgent");
    expect(dueTone(at(2026, 10, 20), false, NOW)).toBe("urgent");
    expect(dueTone(at(2026, 11, 3), false, NOW)).toBe("normal");
    expect(dueTone(null, false, NOW)).toBe("normal");
  });

  it("已结束的任务一律灰", () => {
    expect(dueTone(at(2026, 11, 2, 18), true, NOW)).toBe("normal");
    expect(dueTone(at(2026, 10, 20), true, NOW)).toBe("normal");
  });
});

describe("calendarDayDiff", () => {
  it("按日历日而不是 24 小时计", () => {
    expect(calendarDayDiff(at(2026, 11, 3, 0, 1), at(2026, 11, 2, 23, 59))).toBe(1);
    expect(calendarDayDiff(at(2026, 11, 2, 23, 59), at(2026, 11, 2, 0, 1))).toBe(0);
  });
});
