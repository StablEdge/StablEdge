/** 工作流定时卡测试用的任务与运行索引（「现在」= 2026-11-11 周三 19:00，同对话定时卡的测试）。 */
import type { TaskListItem, TaskRunIndexEntry, TaskSchedule } from "../../types";

export const NOW = new Date(2026, 10, 11, 19, 0).getTime();

export function iso(month: number, day: number, hour: number, minute: number): string {
  return new Date(2026, month - 1, day, hour, minute).toISOString();
}

export function ms(month: number, day: number, hour: number, minute: number): number {
  return new Date(2026, month - 1, day, hour, minute).getTime();
}

export function sched(kind: TaskSchedule["kind"], expr: string): TaskSchedule {
  return { kind, expr, timezone: "Asia/Shanghai" };
}

export function makeTask(id: string, overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id,
    name: `任务 ${id}`,
    enabled: true,
    schedule: sched("daily", "09:00"),
    updatedAt: iso(11, 1, 9, 0),
    nextDueAt: iso(11, 12, 9, 0),
    ...overrides,
  } as TaskListItem;
}

export function makeRun(
  runId: string,
  taskId: string,
  overrides: Partial<TaskRunIndexEntry> = {},
): TaskRunIndexEntry {
  return {
    runId,
    taskId,
    trigger: "schedule",
    status: "succeeded",
    startedAt: iso(11, 11, 9, 0),
    finishedAt: iso(11, 11, 9, 2),
    durationMs: 124_000,
    ...overrides,
  } as TaskRunIndexEntry;
}
