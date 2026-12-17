/**
 * 测试用：`schedule_create` 确认卡元数据（按 sidecar `schedule_card.py` 的 card_version=1 真实结构，
 * 取自 S1 交付的示例）。
 */
import type { ScheduleNextRun } from "../../../generated/commands";

type CardRunFixture = ScheduleNextRun & { label: string };

export function cardRun(over: Partial<CardRunFixture> = {}): CardRunFixture {
  return {
    at_ms: 1_794_992_400_000,
    year: 2026,
    month: 11,
    day: 13,
    weekday: 5,
    hour: 17,
    minute: 0,
    years_from_now: 0,
    show_years_from_now: false,
    label: "2026年11月13日 星期五 17:00",
    ...over,
  };
}

export function scheduleCardInput(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action_name: "周报提醒",
    card_version: 1,
    title: "周报提醒",
    prompt: "整理本周进展\n并发给我",
    when: { weekly: { days: ["fri"], time: "17:00" } },
    timezone: "Asia/Shanghai",
    normalized_rule: {
      rule_kind: "weekly",
      rule_expr: "weekly:5@17:00",
      timezone: "Asia/Shanghai",
    },
    rule_summary: { key: "thread_schedule.rule.weekly", params: { days: "fri", time: "17:00" } },
    recurring: true,
    next_runs: [
      cardRun(),
      cardRun({ at_ms: 1_795_597_200_000, day: 20 }),
      cardRun({
        at_ms: 1_826_528_400_000,
        year: 2027,
        years_from_now: 1,
        show_years_from_now: true,
      }),
    ],
    target: "origin_thread",
    target_options: ["origin_thread", "new_thread"],
    permission_profile: "workspace-write",
    permission_profile_suggested: true,
    permission_profile_options: ["read-only", "workspace-write", "full"],
    editable_fields: ["permission_profile", "target"],
    hard_exceptions: [
      { kind: "knowledge_write", allowed_profile: "workspace-write" },
      { kind: "memory_write", allowed_profile: "full" },
    ],
    hard_exception_notice: "到点时无人值守运行……",
    keep_running_notice: "应用需保持运行……",
    missed_max_age_days: 7,
    high_frequency: false,
    runs_per_day: null,
    frequency_notice: "",
    ...over,
  };
}
