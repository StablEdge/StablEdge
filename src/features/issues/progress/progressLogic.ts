/** 执行进度的纯函数：何时显示、何时持续刷新、进度条百分比、失败退避。 */
import type { IssueRecord } from "../../../generated/commands";
import {
  PROGRESS_BACKOFF_FACTOR,
  PROGRESS_BACKOFF_MAX_MS,
  PROGRESS_FALLBACK_MS,
  PROGRESS_FULL_PERCENT,
} from "./constants";

export type ProgressIssue = Pick<
  IssueRecord,
  "id" | "assigneeKind" | "assigneeThreadId" | "phase" | "stopped"
>;

/** 只有交给 Agent、有执行对话、还没结束的任务才看进度。 */
export function showsProgress(issue: ProgressIssue): boolean {
  return (
    issue.assigneeKind === "agent" && Boolean(issue.assigneeThreadId) && issue.phase === "open"
  );
}

/** 还在执行（没结束、没被停止）才持续刷新；停止了的只读一次。 */
export function progressLive(issue: ProgressIssue): boolean {
  return showsProgress(issue) && !issue.stopped;
}

/** 已完成占总步数的百分比（四舍五入）；没报计划时为 0。 */
export function progressPercent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * PROGRESS_FULL_PERCENT) : 0;
}

/** 连续失败 `failures` 次后的下一次间隔：0 次为兜底间隔，之后逐次乘倍数，封顶。 */
export function progressRetryDelay(failures: number): number {
  return Math.min(
    PROGRESS_FALLBACK_MS * PROGRESS_BACKOFF_FACTOR ** Math.max(0, failures),
    PROGRESS_BACKOFF_MAX_MS,
  );
}
