/**
 * 「派待办给同事」确认卡（sidecar `issue create assignee=colleague` 发出的
 * `input_kind=task_dispatch_confirm`，同事三线接口 §3.2）的题面。取值与 sidecar
 * `app/tools/issue_dispatch_constants.py` 一致：卡片只回确认标记；至少派出一人回
 * `task_dispatched`，free_text 是逐人回执 JSON（`[{name, issue_id?, result, code?}]`）；取消回
 * `task_dispatch_cancelled`。
 */
export const INPUT_KIND_TASK_DISPATCH_CONFIRM = "task_dispatch_confirm";

export const TASK_DISPATCH_MARKER = {
  DISPATCHED: "task_dispatched",
  CANCELLED: "task_dispatch_cancelled",
} as const;

/** 逐人回执的结果（sidecar `RESULT_*`）。 */
export const DISPATCH_RESULT = { DISPATCHED: "dispatched", FAILED: "failed" } as const;
export type DispatchResult = (typeof DISPATCH_RESULT)[keyof typeof DISPATCH_RESULT];

/** 一次最多派给几位同事（sidecar `COLLEAGUES_MAX`）。 */
export const TASK_DISPATCH_COLLEAGUES_MAX = 10;

/** `questions[0].task_dispatch` 里的字段名（sidecar `CARD_*`）。 */
const FIELD = {
  TASK_DISPATCH: "task_dispatch",
  COLLEAGUES: "colleagues",
  USER_UUID: "user_uuid",
  NAME: "name",
  TITLE: "title",
  DESCRIPTION: "description",
  ACCEPTANCE: "acceptance",
  DUE_AT: "due_at",
  PRIORITY: "priority",
  THREAD_ID: "thread_id",
} as const;

/** Agent 提议的一位同事：从 @ 来的带 uuid（卡片直接选中），只有名字的要匹配。 */
export interface DispatchColleague {
  userUuid: string;
  name: string;
}

export interface TaskDispatchSpec {
  colleagues: DispatchColleague[];
  title: string;
  description: string;
  acceptance: string;
  dueAt: number | null;
  priority: number | null;
  /** 发起的对话。 */
  threadId: string;
}

/** 逐人回执（free_text 里的 JSON 数组一项）。 */
export interface DispatchReceipt {
  name: string;
  issueId?: string;
  result: DispatchResult;
  code?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function colleaguesOf(value: unknown): DispatchColleague[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = record(item);
    if (!row) return [];
    const colleague = {
      userUuid: text(row[FIELD.USER_UUID]).trim(),
      name: text(row[FIELD.NAME]).trim(),
    };
    return colleague.name || colleague.userUuid ? [colleague] : [];
  });
}

/** 从 `ask_user_question` 的题目里取出 task_dispatch 题面；没有标题或同事时返回 null。 */
export function parseTaskDispatchConfirm(item: Record<string, unknown>): TaskDispatchSpec | null {
  const spec = record(item[FIELD.TASK_DISPATCH]);
  if (!spec) return null;
  const title = text(spec[FIELD.TITLE]).trim();
  const colleagues = colleaguesOf(spec[FIELD.COLLEAGUES]).slice(0, TASK_DISPATCH_COLLEAGUES_MAX);
  if (!title || colleagues.length === 0) return null;
  return {
    colleagues,
    title,
    description: text(spec[FIELD.DESCRIPTION]),
    acceptance: text(spec[FIELD.ACCEPTANCE]),
    dueAt: integer(spec[FIELD.DUE_AT]),
    priority: integer(spec[FIELD.PRIORITY]),
    threadId: text(spec[FIELD.THREAD_ID]),
  };
}

/** 逐人回执 → free_text（键名与 sidecar `RECEIPT_*` 一致）。 */
export function dispatchReceiptText(receipts: readonly DispatchReceipt[]): string {
  return JSON.stringify(
    receipts.map((r) => ({
      name: r.name,
      result: r.result,
      ...(r.issueId ? { issue_id: r.issueId } : {}),
      ...(r.code ? { code: r.code } : {}),
    })),
  );
}

/** free_text → 逐人回执；解不出来为空表。 */
export function parseDispatchReceipts(receipt: string): DispatchReceipt[] {
  let rows: unknown;
  try {
    rows = JSON.parse(receipt);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((item) => {
    const row = record(item);
    if (!row) return [];
    const result =
      row.result === DISPATCH_RESULT.DISPATCHED
        ? DISPATCH_RESULT.DISPATCHED
        : DISPATCH_RESULT.FAILED;
    const issueId = text(row.issue_id);
    const code = text(row.code);
    return [
      { name: text(row.name), result, ...(issueId ? { issueId } : {}), ...(code ? { code } : {}) },
    ];
  });
}

/** 卡片作答：只回确认标记；free_text 是逐人回执 JSON。 */
export function taskDispatchAnswer(questionId: string, marker: string, receipt = ""): string {
  return JSON.stringify({
    answers: [{ question_id: questionId, selected: [marker], free_text: receipt }],
  });
}
