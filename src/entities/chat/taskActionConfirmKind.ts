/**
 * 「处理同事任务」确认卡（sidecar `issue` 工具 accept / decline / approve / return 发出的
 * `input_kind=task_action_confirm`，同事三线接口 v1 §3.3）的题面。取值与 sidecar
 * `app/tools/issue_inbox_constants.py` 一致：卡片只回确认标记，free_text 是回执摘要；
 * 执行失败时回 `task_action_failed`，free_text 开头是错误码（`CODE: 说明`）。
 */
export const INPUT_KIND_TASK_ACTION_CONFIRM = "task_action_confirm";

export const TASK_ACTION_MARKER = {
  DONE: "task_action_done",
  CANCELLED: "task_action_cancelled",
  FAILED: "task_action_failed",
} as const;

export const TASK_ACTION = {
  ACCEPT: "accept",
  DECLINE: "decline",
  APPROVE: "approve",
  RETURN: "return",
} as const;
export type TaskActionName = (typeof TASK_ACTION)[keyof typeof TASK_ACTION];

/** accept 交给谁（sidecar `TO_THREADS`）。 */
export const TASK_ACTION_TO_THREAD = { THIS: "this", NEW: "new", SELF: "self" } as const;
export type TaskActionToThread = (typeof TASK_ACTION_TO_THREAD)[keyof typeof TASK_ACTION_TO_THREAD];

/** approve / return 走哪一路（宿主 `ReviewVia`）。 */
export const TASK_REVIEW_VIA = { COLLEAGUE: "colleague", THREAD: "thread" } as const;
export type TaskReviewVia = (typeof TASK_REVIEW_VIA)[keyof typeof TASK_REVIEW_VIA];

/** `questions[0].task_action` 里的字段名（sidecar `CARD_*` / `PREVIEW_*`）。 */
const FIELD = {
  TASK_ACTION: "task_action",
  ACTION: "action",
  ITEM_KEY: "item_key",
  ISSUE_ID: "issue_id",
  REASON: "reason",
  COMMENT: "comment",
  TO_THREAD: "to_thread",
  THREAD_ID: "thread_id",
  SOURCE: "source",
  REVIEW_VIA: "review_via",
  EXEC_PREVIEW: "exec_preview",
  WOULD_ACCEPT: "would_accept",
  PREVIEW: "preview",
  TITLE: "title",
  FROM: "from",
  DUE_AT: "due_at",
  SILENT: "silent",
} as const;

const ACTIONS: ReadonlySet<string> = new Set(Object.values(TASK_ACTION));
const TO_THREADS: ReadonlySet<string> = new Set(Object.values(TASK_ACTION_TO_THREAD));
const REVIEW_VIAS: ReadonlySet<string> = new Set(Object.values(TASK_REVIEW_VIA));

/** 接受后的执行方式（宿主现算，只读）。 */
export interface TaskExecPreview {
  silent: boolean;
  /** 宿主 `ExecDefaultReason`（snake_case）。 */
  reason: string;
}

export interface TaskActionSpec {
  action: TaskActionName;
  /** accept / decline：`<来源>:<原始 id>`。 */
  itemKey: string;
  /** approve / return：任务 id。 */
  issueId: string;
  reason: string;
  comment: string;
  toThread: TaskActionToThread;
  /** 发起的对话（to_thread=this 时交给它）。 */
  threadId: string;
  /** accept / decline：`PendingItem.source`。 */
  source: string;
  reviewVia: TaskReviewVia | null;
  execPreview: TaskExecPreview | null;
  wouldAccept: boolean;
  /** 宿主给的原文预览，只给本人看。 */
  title: string;
  from: string;
  dueAt: number | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function execPreviewOf(value: unknown): TaskExecPreview | null {
  const preview = record(value);
  if (!preview) return null;
  return { silent: preview[FIELD.SILENT] === true, reason: text(preview[FIELD.REASON]) };
}

/** 从 `ask_user_question` 的题目里取出 task_action 题面；动作不认识或缺目标时返回 null。 */
export function parseTaskActionConfirm(item: Record<string, unknown>): TaskActionSpec | null {
  const spec = record(item[FIELD.TASK_ACTION]);
  if (!spec) return null;
  const action = text(spec[FIELD.ACTION]);
  if (!ACTIONS.has(action)) return null;
  const itemKey = text(spec[FIELD.ITEM_KEY]);
  const issueId = text(spec[FIELD.ISSUE_ID]);
  if (!itemKey && !issueId) return null;
  const preview = record(spec[FIELD.PREVIEW]);
  const toThread = text(spec[FIELD.TO_THREAD]);
  const reviewVia = text(spec[FIELD.REVIEW_VIA]);
  const dueAt = preview?.[FIELD.DUE_AT];
  return {
    action: action as TaskActionName,
    itemKey,
    issueId,
    reason: text(spec[FIELD.REASON]),
    comment: text(spec[FIELD.COMMENT]),
    toThread: TO_THREADS.has(toThread)
      ? (toThread as TaskActionToThread)
      : TASK_ACTION_TO_THREAD.THIS,
    threadId: text(spec[FIELD.THREAD_ID]),
    source: text(spec[FIELD.SOURCE]),
    reviewVia: REVIEW_VIAS.has(reviewVia) ? (reviewVia as TaskReviewVia) : null,
    execPreview: execPreviewOf(spec[FIELD.EXEC_PREVIEW]),
    wouldAccept: spec[FIELD.WOULD_ACCEPT] === true,
    title: text(preview?.[FIELD.TITLE]),
    from: text(preview?.[FIELD.FROM]),
    dueAt: typeof dueAt === "number" ? dueAt : null,
  };
}

/** 卡片作答：只回确认标记；free_text 是回执摘要或 `CODE: 说明`。 */
export function taskActionAnswer(questionId: string, marker: string, receipt = ""): string {
  return JSON.stringify({
    answers: [{ question_id: questionId, selected: [marker], free_text: receipt }],
  });
}
