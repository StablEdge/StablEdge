/**
 * 「处理同事任务」确认卡的纯函数：作答 → 卡片状态、详情行、去待办页的落点、文案键。
 */
import {
  TASK_ACTION,
  TASK_ACTION_MARKER,
  TASK_ACTION_TO_THREAD,
  type TaskActionName,
  type TaskActionSpec,
} from "../../../entities/chat/taskActionConfirmKind";
import type { DecisionStatus } from "../../chat/decision-card";
import type { IssuesPageRequest } from "../issuesPageRequestStore";
import { TASK_ACTION_CODE } from "./taskActionErrors";
import { PENDING_SOURCE, splitPendingKey } from "./taskActionKey";

/** chat 命名空间下本卡的文案前缀。 */
export const TASK_ACTION_I18N = "question.taskAction";
export const TASK_ACTION_TEST_ID = {
  card: "task-action-card",
  outcome: "task-action-outcome",
  confirm: "task-action-confirm",
  cancel: "task-action-cancel",
  manual: "task-action-manual",
  detail: "task-action-detail",
  exec: "task-action-exec",
  message: "task-action-message",
  messageFailed: "task-action-message-failed",
} as const;

const CODE_SEPARATOR = ":";

interface ParsedAnswer {
  marker: string;
  receipt: string;
}

function parseAnswer(answer: string | undefined): ParsedAnswer | null {
  if (!answer) return null;
  try {
    const first = (
      JSON.parse(answer) as { answers?: { selected?: unknown[]; free_text?: unknown }[] }
    ).answers?.[0];
    const marker = first?.selected?.[0];
    return {
      marker: typeof marker === "string" ? marker : "",
      receipt: typeof first?.free_text === "string" ? first.free_text : "",
    };
  } catch {
    return null;
  }
}

/** 卡片状态：确认标记 → 结局；没答且过期 → 已过期；其余等待中。 */
export function taskActionStatus(answer: string | undefined, expired: boolean): DecisionStatus {
  const parsed = parseAnswer(answer);
  if (parsed?.marker === TASK_ACTION_MARKER.DONE) return "approved";
  if (parsed?.marker === TASK_ACTION_MARKER.FAILED) return "failed";
  if (parsed) return "cancelled";
  return expired ? "expired" : "waiting";
}

/** 执行失败时作答里的错误码（`CODE: 说明` 的 CODE）。 */
export function failedCodeOf(answer: string | undefined): string {
  const parsed = parseAnswer(answer);
  if (parsed?.marker !== TASK_ACTION_MARKER.FAILED) return "";
  return parsed.receipt.split(CODE_SEPARATOR, 1)[0]?.trim() ?? "";
}

/** 作答里的回执原文（free_text）；解不出来为空串。 */
export function receiptOf(answer: string | undefined): string {
  return parseAnswer(answer)?.receipt ?? "";
}

export function isNotPendingFailure(answer: string | undefined): boolean {
  return failedCodeOf(answer) === TASK_ACTION_CODE.NOT_PENDING;
}

/** 卡头标题与确认按钮：按动作取。 */
export function actionKey(action: TaskActionName, part: "title" | "confirm"): string {
  return `${TASK_ACTION_I18N}.${part}.${action}`;
}

/** 本人确认后回给 Agent 的回执（语言无关，Agent 只当事实读）。 */
export function doneReceipt(spec: TaskActionSpec): string {
  if (spec.action !== TASK_ACTION.ACCEPT) return spec.action;
  return `${spec.action} to_thread=${spec.toThread}`;
}

/** 卡片过期后「去待办页处理」的落点。 */
export function pageRequestOf(spec: TaskActionSpec): IssuesPageRequest {
  if (spec.issueId) return { issueId: spec.issueId };
  const key = splitPendingKey(spec.itemKey);
  if (!key) return {};
  if (key.source === PENDING_SOURCE.COLLEAGUE_TASK) return { offerId: key.rawId };
  if (key.source === PENDING_SOURCE.DECLINED_BACK) return { issueId: key.rawId };
  return { intakeId: key.rawId };
}

export interface DetailRow {
  labelKey: string;
  value: string;
}

/**
 * 详情行（标题在卡头摘要里，这里不重复）；`due` 是格式化好的截止时间。`skip` 是卡上正在编辑的留言字段，
 * 由编辑框单独显示。
 */
export function detailRows(spec: TaskActionSpec, due: string, skip?: string): DetailRow[] {
  const rows: DetailRow[] = [];
  const add = (field: string, value: string) => {
    if (field === skip) return;
    if (value.trim()) rows.push({ labelKey: `${TASK_ACTION_I18N}.field.${field}`, value });
  };
  add("from", spec.from);
  add("due", due);
  add("reason", spec.reason);
  add("comment", spec.comment);
  return rows;
}

/** accept 交给谁的文案键。 */
export function toThreadKey(spec: TaskActionSpec): string | null {
  if (spec.action !== TASK_ACTION.ACCEPT) return null;
  const target = spec.toThread || TASK_ACTION_TO_THREAD.THIS;
  return `${TASK_ACTION_I18N}.toThread.${target}`;
}

/** 接受后执行方式那一行的文案键（只读，宿主现算）；没有预览时为 null。 */
export function execKeys(spec: TaskActionSpec): { mode: string; reason: string } | null {
  if (spec.action !== TASK_ACTION.ACCEPT || !spec.execPreview) return null;
  return {
    mode: `${TASK_ACTION_I18N}.exec.${spec.execPreview.silent ? "silent" : "confirm"}`,
    reason: `${TASK_ACTION_I18N}.execReason.${spec.execPreview.reason}`,
  };
}
