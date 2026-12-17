import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/scheduleCases.json";
import {
  MONTHLY_EXPR_PREFIX,
  MONTHLY_MAX_DAY,
  MONTHLY_MAX_LEAD_DAYS,
  PREVIEW_TRIGGER_COUNT,
} from "./constants";
import {
  buildMonthlyExpr,
  isMonthlyExpr,
  nextDueAfter,
  nextTriggers,
  parseMonthlyExpr,
} from "./scheduleRule";

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

describe("scheduleRule（与 Rust task_sched::monthly_tests 共用 fixture 对拍）", () => {
  it("常量与 Rust 同值", () => {
    expect(MONTHLY_EXPR_PREFIX).toBe("monthly:");
    expect(MONTHLY_MAX_DAY).toBe(31);
    expect(MONTHLY_MAX_LEAD_DAYS).toBe(28);
    expect(PREVIEW_TRIGGER_COUNT).toBeGreaterThan(0);
  });

  it.each(fixture.cases)("$name", (testCase) => {
    const schedule = { kind: "daily" as const, expr: testCase.expr, timezone: testCase.timezone };
    const got = nextTriggers(schedule, Date.parse(testCase.now), testCase.next.length).map(iso);
    expect(got).toEqual(testCase.next);
  });

  it.each(fixture.invalid)("非法 expr %s 不调度", (expr) => {
    expect(parseMonthlyExpr(expr)).toBeNull();
    expect(nextDueAfter({ kind: "daily", expr, timezone: "UTC" }, Date.now())).toBeNull();
  });

  it("构造与解析往返", () => {
    const expr = buildMonthlyExpr({ day: 31, leadDays: 3, hour: 9, minute: 5 });
    expect(expr).toBe("monthly:31@3@09:05");
    expect(isMonthlyExpr(expr)).toBe(true);
    expect(parseMonthlyExpr(expr)).toEqual({ day: 31, leadDays: 3, hour: 9, minute: 5 });
    expect(isMonthlyExpr("09:00")).toBe(false);
  });

  it("interval 与 Rust 一致：0 钳到最小间隔，非数字非法", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(nextDueAfter({ kind: "interval", expr: "15", timezone: "" }, now)).toBe(
      now + 15 * 60_000,
    );
    expect(nextDueAfter({ kind: "interval", expr: "0", timezone: "" }, now)).toBe(now + 60_000);
    expect(nextDueAfter({ kind: "interval", expr: "abc", timezone: "" }, now)).toBeNull();
  });

  it("非法时区按本机时区兜底仍可预览", () => {
    const got = nextTriggers({ kind: "daily", expr: "09:00", timezone: "Not/AZone" }, 0, 2);
    expect(got).toHaveLength(2);
  });
});
