import { beforeAll, describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { i18n, initI18n } from "../../i18n";
import { cardRun } from "./__fixtures__/scheduleCardFixtures";
import {
  formatScheduleTime,
  nextRunBrief,
  ruleSummaryLabel,
  scheduleWhenShort,
  titleHasTime,
} from "./scheduleFormat";

// 设计稿 schedule-card-slim 的时间写法 T2 / T3 / T5 / T6，用真实 zh-CN 文案。
// 「现在」= 2026-12-01 周二 17:00（本地时区）。
const NOW = new Date(2026, 11, 1, 17, 0).getTime();
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();

describe("定时时间写法（真实 zh-CN 文案）", () => {
  let t: TFunction;
  beforeAll(async () => {
    await initI18n("zh-CN");
    t = i18n.t.bind(i18n) as TFunction;
  });

  it("T2 完整写法：月日 + 周X + 时刻，同年不写年，跨年写年", () => {
    expect(formatScheduleTime(t, at(12, 1, 23), NOW)).toBe("12月1日 周二 23:00");
    expect(formatScheduleTime(t, at(1, 3, 9, 0, 2027), NOW)).toBe("2027年1月3日 周日 09:00");
  });

  it("T3 短写法：今天 / 明天 / 昨天，7 天内写周X，更远写月日，跨年带年", () => {
    expect(scheduleWhenShort(t, at(12, 1, 23), NOW)).toBe("今天 23:00");
    expect(scheduleWhenShort(t, at(12, 2, 9), NOW)).toBe("明天 09:00");
    expect(scheduleWhenShort(t, at(11, 30, 9), NOW)).toBe("昨天 09:00");
    expect(scheduleWhenShort(t, at(12, 4, 17), NOW)).toBe("周五 17:00");
    expect(scheduleWhenShort(t, at(12, 18, 17), NOW)).toBe("12月18日 17:00");
    expect(scheduleWhenShort(t, at(1, 3, 9, 0, 2027), NOW)).toBe("2027年1月3日 09:00");
  });

  it("T6 标题里已有同一时刻时只写日子；别的时刻照写", () => {
    expect(titleHasTime("23:00 夜间渲染 电池起火样稿", at(12, 1, 23))).toBe(true);
    expect(titleHasTime("9:30 站会", at(12, 2, 9, 30))).toBe(true);
    expect(titleHasTime("123:00 不是时刻", at(12, 1, 23))).toBe(false);
    expect(titleHasTime("周报提醒", at(12, 4, 17))).toBe(false);
    expect(scheduleWhenShort(t, at(12, 1, 23), NOW, "23:00 夜间渲染 电池起火样稿")).toBe("今天");
    expect(scheduleWhenShort(t, at(12, 1, 23), NOW, "22:00 备份")).toBe("今天 23:00");
  });

  it("T5 重复任务的「下次」：规则已含时刻只写日子，否则今天只写时刻", () => {
    const friday = cardRun({ at_ms: at(12, 4, 17), month: 12, day: 4, hour: 17, minute: 0 });
    expect(nextRunBrief(t, friday, true, NOW)).toBe("12月4日");
    const soon = cardRun({ at_ms: at(12, 1, 17, 10), month: 12, day: 1, hour: 17, minute: 10 });
    expect(nextRunBrief(t, soon, false, NOW)).toBe("17:10");
    expect(nextRunBrief(t, friday, false, NOW)).toBe("12月4日 17:00");
  });

  it("T5 单次规则：旁边另有时间时只写「运行一次」，其余照旧内嵌时间", () => {
    const once = { key: "thread_schedule.rule.once", params: { at_ms: String(at(12, 1, 23)) } };
    expect(ruleSummaryLabel(t, once, { onceShort: true })).toBe("运行一次");
    expect(ruleSummaryLabel(t, once)).toContain("12月1日 周二 23:00 运行一次");
    const daily = { key: "thread_schedule.rule.daily", params: { time: "09:00" } };
    expect(ruleSummaryLabel(t, daily, { onceShort: true })).toBe("每天 09:00");
  });
});
