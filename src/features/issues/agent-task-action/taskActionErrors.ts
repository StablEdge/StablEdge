/**
 * 「处理同事任务」确认卡执行失败时回给 Agent 的错误码（`task_action_failed` 的 free_text 开头）。
 * 命令抛的 `CommandError` 用它自己的码；前端自己判出来的用这里的码（登记在 docs/error-codes.md）。
 * 纯常量与纯函数，卡片可以静态引入。
 */
export const TASK_ACTION_CODE = {
  /** 这一条已经不在等本人处理（已接受、已拒绝、已自动接收或已撤回）。与宿主同名码一致。 */
  NOT_PENDING: "ISSUE_ITEM_NOT_PENDING",
  /** 题面里的 item_key / issue_id 认不出来。 */
  TARGET_MISSING: "ISSUE_ACTION_TARGET_MISSING",
  /** 同事任务已接受，但本机待办没建好（待办页「去看看」能补救）。 */
  ACCEPTED_WITHOUT_ISSUE: "ISSUE_ACTION_ACCEPTED_WITHOUT_ISSUE",
  /** 其他没有错误码的失败。 */
  FAILED: "ISSUE_ACTION_EXEC_FAILED",
} as const;
export type TaskActionCode = (typeof TASK_ACTION_CODE)[keyof typeof TASK_ACTION_CODE];

export class TaskActionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "TaskActionError";
  }
}

const RECEIPT_SEPARATOR = ": ";

/** `task_action_failed` 的 free_text：`CODE: 说明`（sidecar 只取开头的码）。说明与码相同时不重复。 */
export function failedReceipt(code: string, detail: string): string {
  return detail && detail !== code ? `${code}${RECEIPT_SEPARATOR}${detail}` : code;
}
