/** 运行记录子页的取数与分组（全部 / 未读，按到点那天分「今天 / 更早」），纯函数。 */
import type { ThreadScheduleRunDto } from "../../../generated/commands";
import { RUN_GROUP, RUN_VIEW, type RunGroup, type RunView } from "./listLayout";
import { allUnreadRuns } from "./unreadRuns";

export interface RunSection {
  key: RunGroup;
  runs: ThreadScheduleRunDto[];
}

/** 本地时区当天零点。 */
export function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/**
 * 「未读」看全部未读（第一页 + 另取齐的未读），按到点时间倒序；「全部」就是已翻到的记录。
 */
export function visibleRuns(
  view: RunView,
  runs: readonly ThreadScheduleRunDto[],
  unreadExtra: readonly ThreadScheduleRunDto[],
): ThreadScheduleRunDto[] {
  if (view === RUN_VIEW.ALL) return [...runs];
  return allUnreadRuns(runs, unreadExtra).sort((a, b) => b.due_at - a.due_at);
}

/** 按到点那天分组，空组不出；组内保持传入顺序。 */
export function groupRunsByDay(runs: readonly ThreadScheduleRunDto[], now: number): RunSection[] {
  const today = startOfLocalDay(now);
  const sections: RunSection[] = [
    { key: RUN_GROUP.TODAY, runs: runs.filter((run) => run.due_at >= today) },
    { key: RUN_GROUP.EARLIER, runs: runs.filter((run) => run.due_at < today) },
  ];
  return sections.filter((section) => section.runs.length > 0);
}
