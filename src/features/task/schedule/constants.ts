/**
 * 定时工作流的常量。数据（设了定时的任务 + 运行索引）供消息中心「定时」页签里的工作流条目
 * （用户 11-16 定，方案 B：有新运行的工作流列进「定时」页签，页签与「消息」按钮一起亮）。
 */

/** 运行落盘事件常常一次来好几条（开始 / 结束 / 跳过），合并后再读。 */
export const WORKFLOW_SCHEDULE_REFRESH_DEBOUNCE_MS = 400;

/** 文案所在 namespace（任务中心的 `tasks`）。 */
export const TASKS_I18N_NS = "tasks";

/** 消息中心工作流条目的文案键前缀（`tasks` namespace）。 */
export const WORKFLOW_CENTER_I18N_PREFIX = "workflowCenter";

/** 运行状态文案键前缀（`tasks` namespace 里任务中心现成的「成功 / 失败 / 超时」）。 */
export const TASK_RUN_STATUS_I18N_PREFIX = "status.";

/** 工作流条目卡片上的按钮（文案键 = `${WORKFLOW_CENTER_I18N_PREFIX}.action.` + 取值）。 */
export const WORKFLOW_CENTER_ACTION = {
  OPEN_RUNS: "openRuns",
  ACK: "ack",
} as const;
export type WorkflowCenterAction =
  (typeof WORKFLOW_CENTER_ACTION)[keyof typeof WORKFLOW_CENTER_ACTION];

/** 失败的工作流条目在列表行上的标签色（`ToneTag` 的 tone）。 */
export const WORKFLOW_FAILED_TONE = "danger";

/** day 条详情里每次运行的小标题：「时间 · 状态」（与消息中心抬头的分隔一致）。 */
export const WORKFLOW_LINE_SEPARATOR = " · ";
