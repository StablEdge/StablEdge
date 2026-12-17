/**
 * 从一次定时运行的详情里取卡片摘要要用的东西（纯函数）：
 *
 * - 失败「卡在哪一步」：第一个失败 / 超时的节点；节点没有自定义名字，展示名用节点类型的文案
 *   （与运行详情页一致）。
 * - 成功的「结果一句」：运行记录已有的 `summary`（运行时取最后一个 Agent 节点的摘要）的第一行，
 *   没有就空；不为此改运行记录结构。
 *
 * 运行索引里没有这些，只对没看过的卡按需读一次运行详情（`workflowScheduleStore`）。
 */
import type { TaskRunRecord, TaskRunStatus } from "../types";

export interface WorkflowFailure {
  /** 第几步（1 起）：优先用记录里的真实执行序号，旧记录按出现顺序。 */
  step: number;
  nodeType: string;
  /** 这一步的错误摘要；没有时为空串。 */
  error: string;
}

const FAILED_NODE_STATUSES: readonly TaskRunStatus[] = ["failed", "timeout"];
const SUCCEEDED: TaskRunStatus = "succeeded";

export interface WorkflowRunDetail {
  /** 卡在哪一步；`null` = 没有失败节点。 */
  failure: WorkflowFailure | null;
  /** 成功运行的结果一句；`null` = 不是成功或没有摘要。 */
  result: string | null;
}

export function failureOf(record: TaskRunRecord): WorkflowFailure | null {
  const nodeRuns = record.nodeRuns ?? [];
  const index = nodeRuns.findIndex((run) => FAILED_NODE_STATUSES.includes(run.status));
  if (index < 0) return null;
  const nodeRun = nodeRuns[index];
  return {
    step: nodeRun.seq ?? index + 1,
    nodeType: nodeRun.type,
    error: (nodeRun.summary ?? "").trim(),
  };
}

export function resultOf(record: TaskRunRecord): string | null {
  if (record.status !== SUCCEEDED) return null;
  const line = (record.summary ?? "")
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? null;
}

export function runDetailOf(record: TaskRunRecord): WorkflowRunDetail {
  return { failure: failureOf(record), result: resultOf(record) };
}
