/**
 * 「等你回答」组里的问题行（Q175 ②「全局待答」）：问题表跨对话汇总的每条待答问题一行，
 * 等得最久的在前。纯函数，不碰 store、i18n 与 IPC。
 *
 * 问题属于哪条任务：任务的执行对话（`assigneeThreadId`）就是提问的对话、问题所在的主对话或
 * 回答要回传到的对话。属于任务的行标题用任务名，不属于的由调用方给「对话 · 对话名」。
 *
 * 去重：任务在等回答（`awaiting_answer`）、且它的执行对话有待答问题时，列表只留问题行、
 * 不再画这条任务；宿主收件箱计数里已经算了这条任务，角标要减掉。
 */
import type { IssueRecord, ThreadQuestionPendingItem } from "../../../generated/commands";
import { ENDED_STATUSES } from "../list/constants";
import type { IssueListRowBase } from "../list/rowTypes";
import {
  QUESTION_GROUP,
  QUESTION_ROW_NO_PRIORITY,
  QUESTION_ROW_TITLE_SEPARATOR,
  QUESTION_TASK_STATUS,
} from "./constants";

export interface IssueListQuestionRow extends IssueListRowBase {
  kind: "question";
  item: ThreadQuestionPendingItem;
  /** 问题属于的任务；不属于任务时为 null。 */
  issue: IssueRecord | null;
  /** 提问所在的对话（来源对话，取不到退回主对话）。 */
  threadId: string;
}

/** 问题牵涉的对话：提问的、所在主对话、回答回传到的。 */
function questionThreads(item: ThreadQuestionPendingItem): string[] {
  const { question } = item;
  return [question.source_thread_id, question.master_thread_id, question.answer_to_thread_id];
}

/** 问题属于哪条任务：没结束、执行对话是问题牵涉的对话之一；等回答的任务优先。 */
export function issueOfQuestion(
  item: ThreadQuestionPendingItem,
  issues: readonly IssueRecord[],
): IssueRecord | null {
  const threads = questionThreads(item);
  const candidates = issues.filter(
    (issue) =>
      issue.assigneeThreadId !== null &&
      threads.includes(issue.assigneeThreadId) &&
      !ENDED_STATUSES.includes(issue.status),
  );
  return candidates.find((issue) => issue.status === QUESTION_TASK_STATUS) ?? candidates[0] ?? null;
}

/** 不属于任务时的标题：「对话 · 对话名」；对话名取不到只写「对话」。 */
export function questionThreadTitle(item: ThreadQuestionPendingItem, threadLabel: string): string {
  const name = item.source_thread_title ?? item.master_title ?? "";
  return name ? `${threadLabel}${QUESTION_ROW_TITLE_SEPARATOR}${name}` : threadLabel;
}

export function questionRow(
  item: ThreadQuestionPendingItem,
  issues: readonly IssueRecord[],
  threadLabel: string,
): IssueListQuestionRow {
  const { question } = item;
  const issue = issueOfQuestion(item, issues);
  return {
    kind: "question",
    id: question.id,
    title: issue ? issue.title : questionThreadTitle(item, threadLabel),
    source: issue?.source ?? "",
    groupKey: QUESTION_GROUP,
    priority: issue?.priority ?? QUESTION_ROW_NO_PRIORITY,
    dueAt: issue?.dueAt ?? null,
    createdAt: question.created_at_ms,
    updatedAt: question.updated_at_ms,
    sourceLink: null,
    item,
    issue,
    threadId: question.source_thread_id || question.master_thread_id,
  };
}

/** 全部问题行，按提问时间升序（宿主已排好，这里再排一次保证稳定）。 */
export function questionRows(
  items: readonly ThreadQuestionPendingItem[],
  issues: readonly IssueRecord[],
  threadLabel: string,
): IssueListQuestionRow[] {
  return items
    .map((item) => questionRow(item, issues, threadLabel))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** 已建好的问题行替代了哪些任务：在等回答、且执行对话有待答问题。 */
export function replacedIssueIds(rows: readonly IssueListQuestionRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.issue && row.issue.status === QUESTION_TASK_STATUS) ids.add(row.issue.id);
  }
  return ids;
}

/** 被问题行替代、不再单独列出的任务 id（直接从汇总条目算）。 */
export function dedupedIssueIds(
  items: readonly ThreadQuestionPendingItem[],
  issues: readonly IssueRecord[],
): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    const issue = issueOfQuestion(item, issues);
    if (issue && issue.status === QUESTION_TASK_STATUS) ids.add(issue.id);
  }
  return ids;
}

/**
 * 角标要额外加的件数：问题条数减去被替代的任务数（那些任务已在宿主收件箱计数里）。
 * 不会是负数。sidecar 的 ask_user 内存计数不在这里。
 */
export function pendingQuestionExtra(
  items: readonly ThreadQuestionPendingItem[],
  issues: readonly IssueRecord[],
): number {
  return Math.max(0, items.length - dedupedIssueIds(items, issues).size);
}
