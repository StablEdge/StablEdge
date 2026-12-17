/**
 * 消息中心工作流条目的测试样例（消息中心那边的测试也用，hook 自己用 vi.mock 替掉）。
 * 默认：任务 a「日报」，2026-11-11 09:02 结束、用时 2 分 4 秒，详情还没读回来。
 */
import {
  WORKFLOW_ITEM_KIND,
  workflowItemId,
  type WorkflowCenterRun,
  type WorkflowDayItem,
  type WorkflowRunItem,
} from "../workflowCenterItems";
import { ms } from "./workflowFixtures";

const DEFAULT_TASK_ID = "a";
const DEFAULT_TITLE = "日报";
const DEFAULT_FINISHED_AT = ms(11, 11, 9, 2);
const DEFAULT_DURATION_MS = 124_000;
const DEFAULT_DAY = "2026-11-11";

export function workflowCenterRun(patch: Partial<WorkflowCenterRun> = {}): WorkflowCenterRun {
  return {
    runId: "r1",
    status: "succeeded",
    failed: false,
    finishedAtMs: DEFAULT_FINISHED_AT,
    durationMs: DEFAULT_DURATION_MS,
    detail: undefined,
    ...patch,
  };
}

/** 一次失败的 run 条；`run` 默认 failed。id 跟着 run.runId（`run:<runId>`）。 */
export function workflowRunItem(
  patch: Partial<Omit<WorkflowRunItem, "kind">> = {},
): WorkflowRunItem {
  const run = patch.run ?? workflowCenterRun({ status: "failed", failed: true });
  return {
    kind: WORKFLOW_ITEM_KIND.RUN,
    id: workflowItemId(WORKFLOW_ITEM_KIND.RUN, run.runId),
    taskId: DEFAULT_TASK_ID,
    title: DEFAULT_TITLE,
    timeMs: run.finishedAtMs,
    ...patch,
    run,
  };
}

/** 一天的 day 条；`runs` 默认一次成功。时间跟着 runs[0]。 */
export function workflowDayItem(
  patch: Partial<Omit<WorkflowDayItem, "kind">> = {},
): WorkflowDayItem {
  const runs = patch.runs ?? [workflowCenterRun()];
  const taskId = patch.taskId ?? DEFAULT_TASK_ID;
  return {
    kind: WORKFLOW_ITEM_KIND.DAY,
    id: workflowItemId(WORKFLOW_ITEM_KIND.DAY, taskId, DEFAULT_DAY),
    taskId,
    title: DEFAULT_TITLE,
    timeMs: runs[0].finishedAtMs,
    ...patch,
    runs,
  };
}
