import { describe, expect, it } from "vitest";
import { cardRun, scheduleCardInput } from "./__fixtures__/scheduleCardFixtures";
import { HOUR_MS, MINUTE_MS } from "./constants";
import { scheduleCardOf } from "./scheduleCard";
import { frequencyText, hardExceptionLines, keepRunningText } from "./scheduleCardText";
import { nextRunLabel, relativeLabel, ruleSummaryLabel } from "./scheduleFormat";
import { scheduleProfileOf, scheduleTargetOf } from "./scheduleGuards";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key;

function parsed(over: Record<string, unknown> = {}) {
  const card = scheduleCardOf(scheduleCardInput(over));
  if (!card) throw new Error("fixture invalid");
  return card;
}

describe("schedule guards", () => {
  it("收窄权限档与去处，非法值回落", () => {
    expect(scheduleProfileOf("full")).toBe("full");
    expect(scheduleProfileOf("root")).toBe("read-only");
    expect(scheduleTargetOf("new_thread")).toBe("new_thread");
    expect(scheduleTargetOf(undefined)).toBe("origin_thread");
  });

  it("确认卡元数据按真实结构解析，越界字段取保守缺省", () => {
    expect(parsed()).toMatchObject({
      title: "周报提醒",
      recurring: true,
      target: "origin_thread",
      permission_profile: "workspace-write",
      permission_profile_suggested: true,
      editable_fields: ["permission_profile", "target"],
      hard_exceptions: [
        { kind: "knowledge_write", allowed_profile: "workspace-write" },
        { kind: "memory_write", allowed_profile: "full" },
      ],
      missed_max_age_days: 7,
      runs_per_day: null,
    });
    const loose = parsed({
      permission_profile: "root",
      target_options: ["elsewhere"],
      editable_fields: ["title", "target"],
      rule_summary: { key: "thread_schedule.rule.daily", params: { time: "08:00", bad: 1 } },
      next_runs: [cardRun(), cardRun(), cardRun(), cardRun()],
    });
    expect(loose.permission_profile).toBe("read-only");
    expect(loose.target_options).toEqual(["origin_thread", "new_thread"]);
    expect(loose.editable_fields).toEqual(["target"]);
    expect(loose.rule_summary.params).not.toHaveProperty("bad");
    expect(loose.next_runs).toHaveLength(3);
  });

  it("card_version 不是 1 或主干缺失时返回 null（交给通用卡兜底）", () => {
    expect(scheduleCardOf(null)).toBeNull();
    expect(scheduleCardOf(scheduleCardInput({ card_version: 2 }))).toBeNull();
    expect(scheduleCardOf(scheduleCardInput({ title: undefined }))).toBeNull();
    expect(scheduleCardOf(scheduleCardInput({ next_runs: [] }))).toBeNull();
    expect(scheduleCardOf(scheduleCardInput({ next_runs: [cardRun({ year: NaN })] }))).toBeNull();
  });

  it("完整写法：月日 + 周X + 时刻，同年不写年、跨年写年，≥1 年加 X 年后（T2）", () => {
    const now = new Date(2026, 10, 12, 12, 0).getTime();
    expect(nextRunLabel(t, cardRun(), now)).toBe(
      'thread_schedule.when.full{"ns":"tasks","day":"11月13日","weekday":"周五","time":"17:00"}',
    );
    const far = cardRun({ year: 2028, years_from_now: 2, show_years_from_now: true });
    const farLabel = nextRunLabel(t, far, now);
    expect(farLabel).toContain('"day":"2028年11月13日"');
    expect(farLabel).toContain('thread_schedule.yearsLater{"count":2}');
  });

  it("规则简述用 tasks 里共用的键，星期号与英文缩写都换成星期名", () => {
    const named = {
      key: "thread_schedule.rule.weekly",
      params: { days: "mon,fri", time: "09:00" },
    };
    const label = ruleSummaryLabel(t, named);
    expect(label).toContain('"ns":"tasks"');
    expect(label).toContain(
      String.raw`"days":"周一threadSchedule.weekday.separator{\"ns\":\"tasks\"}周五"`,
    );
    const iso = { key: "thread_schedule.rule.weekly", params: { days: "1,5", time: "09:00" } };
    expect(ruleSummaryLabel(t, iso)).toBe(label);
  });

  it("相对时间按分钟 / 小时取整", () => {
    expect(relativeLabel(t, 10 * MINUTE_MS, 0)).toBe(
      'thread_schedule.relative.minutes{"count":10}',
    );
    expect(relativeLabel(t, 3 * HOUR_MS, 0)).toBe('thread_schedule.relative.hours{"count":3}');
    expect(relativeLabel(t, 0, 0)).toBe("thread_schedule.relative.soon");
  });

  it("提示文案用结构化字段拼 i18n，缺失时才退回 sidecar 原文", () => {
    const install = parsed({ hard_exceptions: [{ kind: "install", allowed_profile: "root" }] });
    // 硬例外文案在 chat namespace，与任务中心共用，调用时显式带 ns。
    expect(hardExceptionLines(t, install)).toEqual([
      'thread_schedule.hardException.install{"ns":"chat"}',
    ]);
    const lines = hardExceptionLines(t, parsed());
    expect(lines[0]).toContain(
      'thread_schedule.hardException.knowledge_write.unless.workspaceWrite{"ns":"chat"',
    );
    expect(lines[1]).toContain(
      'thread_schedule.hardException.memory_write.unless.full{"ns":"chat"',
    );
    expect(hardExceptionLines(t, parsed({ hard_exceptions: [{ kind: "teleport" }] }))).toEqual([
      'thread_schedule.hardException.other{"ns":"chat","kind":"teleport"}',
    ]);
    expect(hardExceptionLines(t, parsed({ hard_exceptions: [] }))).toEqual([
      "到点时无人值守运行……",
    ]);

    expect(keepRunningText(t, parsed())).toBe('thread_schedule.confirm.keepRunning{"count":7}');
    expect(keepRunningText(t, parsed({ missed_max_age_days: null }))).toBe("应用需保持运行……");

    expect(frequencyText(t, parsed())).toBeNull();
    expect(frequencyText(t, parsed({ high_frequency: true, runs_per_day: 144 }))).toBe(
      'thread_schedule.confirm.highFrequency{"count":144}',
    );
    const noCount = parsed({ high_frequency: true, frequency_notice: "每天约 96 次" });
    expect(frequencyText(t, noCount)).toBe("每天约 96 次");
  });
});
