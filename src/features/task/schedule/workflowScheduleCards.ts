/**
 * 定时工作流「算哪些运行」的规则（纯函数）。最初为标题栏「定时」面板的卡片模型写，面板删掉后
 * 卡片模型也已删（维护者 11-16 定）；留下的规则供消息中心工作流条目（`workflowCenterItems.ts`）与
 * 任务中心记看过（`useWorkflowScheduleSync`）。
 *
 * - 只算 trigger=schedule 的运行：手动、测试运行不算。
 * - 「已结束」= 成功 / 失败 / 超时；取消、跳过、排队、运行中都不算。失败和超时都按失败。
 */
import type { TaskRunIndexEntry, TaskRunStatus } from "../types";

const SCHEDULE_TRIGGER = "schedule";
/** 算「已结束」的状态；失败和超时都按失败显示。 */
const COUNTED_STATUSES: readonly TaskRunStatus[] = ["succeeded", "failed", "timeout"];
const FAILED_STATUSES: readonly TaskRunStatus[] = ["failed", "timeout"];

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isScheduled(run: TaskRunIndexEntry): boolean {
  return run.trigger === SCHEDULE_TRIGGER;
}

/** 运行列表按开始时间新的在前（宿主索引已是这个顺序，这里不依赖它）。 */
function newestFirst(runs: readonly TaskRunIndexEntry[]): TaskRunIndexEntry[] {
  return [...runs].sort((a, b) => (parseTime(b.startedAt) ?? 0) - (parseTime(a.startedAt) ?? 0));
}

/** 运行的结束时刻（毫秒）：结束时间，没有就用开始时间。 */
export function finishedAtOf(run: TaskRunIndexEntry | null): number | null {
  return parseTime(run?.finishedAt) ?? parseTime(run?.startedAt);
}

/** 算「新运行」的那些：已结束的定时运行（成功 / 失败 / 超时）；手动、测试、取消、跳过、运行中都不算。 */
export function isFinishedScheduledRun(run: TaskRunIndexEntry): boolean {
  return isScheduled(run) && COUNTED_STATUSES.includes(run.status);
}

/** 失败和超时都按失败算。 */
export function isFailedRunStatus(status: TaskRunStatus): boolean {
  return FAILED_STATUSES.includes(status);
}

/** 最近一次已结束的定时运行的结束时间（任务中心里打开运行记录时记为看过用）。 */
export function lastScheduledFinishedAt(runs: readonly TaskRunIndexEntry[]): number | null {
  const last = newestFirst(runs).find(isFinishedScheduledRun) ?? null;
  return finishedAtOf(last);
}
