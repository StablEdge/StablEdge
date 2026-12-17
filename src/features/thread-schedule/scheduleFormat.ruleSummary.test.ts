import { beforeAll, describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { i18n, initI18n } from "../../i18n";
import { ruleSummaryLabel } from "./scheduleFormat";

// 原 inbox/ruleSummary.test.ts（F2 formatRuleSummary）：合流后规则简述只剩 scheduleFormat.ruleSummaryLabel 一份。
describe("ruleSummaryLabel（真实 zh-CN 文案）", () => {
  let t: TFunction;
  beforeAll(async () => {
    await initI18n("zh-CN");
    t = i18n.t.bind(i18n) as TFunction;
  });

  it("按宿主给的 key 和参数渲染", () => {
    expect(
      ruleSummaryLabel(t, { key: "thread_schedule.rule.daily", params: { time: "09:00" } }),
    ).toBe("每天 09:00");
    expect(
      ruleSummaryLabel(t, {
        key: "thread_schedule.rule.weekly",
        params: { days: "1,5", time: "08:30" },
      }),
    ).toBe("每周一、周五 08:30");
    expect(
      ruleSummaryLabel(t, {
        key: "thread_schedule.rule.hourly",
        params: { hours: "2", minute: "5" },
      }),
    ).toBe("每 2 小时，在第 05 分");
    expect(
      ruleSummaryLabel(t, {
        key: "thread_schedule.rule.yearly",
        params: { month: "3", day: "8", time: "10:00" },
      }),
    ).toBe("每年 3 月 8 日 10:00");
  });

  it("单次规则把 at_ms 渲染成本地时间", () => {
    const text = ruleSummaryLabel(t, {
      key: "thread_schedule.rule.once",
      params: { at_ms: String(Date.UTC(2026, 0, 2, 3, 4)) },
    });
    expect(text).toMatch(/运行一次$/);
    // 完整写法：月日 + 周X + 时刻（同年不写年，跨年才写；这里只核月日与时刻）。
    expect(text).toMatch(/1月2日 周五 \d{2}:\d{2} 运行一次$/);
  });
});
