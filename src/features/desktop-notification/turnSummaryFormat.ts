import { INFO_NOTIFY_KIND } from "./actionRequiredOptions";
import { replyExcerpt, replyNotificationTag } from "./replyNotifications";
import { turnSummaryText as t } from "./turnSummaryText";
import { turnSummaryTitleKey } from "./turnSummaryTitle";

/**
 * 合成通知（`turnSummaryNotifications.ts`）的标题、正文、计数与信息通知选项：只拼文案，不持有状态。
 */

/** 回复正文与计数、标题与对话名之间的分隔（与语言无关的中点）。 */
const LEAD_SEPARATOR = " · ";
const SINGLE_COUNT = 1;

export interface TurnSummaryOptions {
  /** 没有待确认时点击后滚到的锚点（本轮最后一段回复）。 */
  anchorId?: string;
  /** 专注模式：标题与回复摘要（「无需处理」时 text 为空）。 */
  lead?: { title: string; text: string };
  /** 本轮写过待办清单且结束时全部完成：标题才用「任务完成」，否则是「已回复」。 */
  todosCompleted?: boolean;
  /** 对话名：标题写成「标题 · 对话名」，分得清是哪个对话答完了；取不到时只写标题。 */
  threadName?: string;
  /** 本轮回复全文：没有 `lead` 时正文写它的第一行（规则见 `replyNotifications`）。 */
  reply?: string;
}

function countText(count: number, base: string): string {
  if (count <= 0) return "";
  return count === SINGLE_COUNT ? t(`${base}.single`) : t(`${base}.multiple`, { count });
}

/** 「2 个产物，1 项待确认」；两者都为 0 时返回空串，对应字样都不出现。 */
export function formatTurnSummaryCounts(artifactCount: number, pendingCount: number): string {
  return [
    countText(artifactCount, "notify.turnSummary.artifacts"),
    countText(pendingCount, "notify.turnSummary.pending"),
  ]
    .filter(Boolean)
    .join(t("notify.turnSummary.separator"));
}

export function summaryBody(options: TurnSummaryOptions, counts: string): string {
  const head = options.lead ? options.lead.text : replyExcerpt(options.reply ?? "");
  const body = [head, counts].filter(Boolean).join(LEAD_SEPARATOR);
  return options.lead ? body : body || t("notify.turnCompleted.body");
}

export function summaryTitle(options: TurnSummaryOptions, pending: boolean): string {
  const title = options.lead
    ? options.lead.title
    : t(turnSummaryTitleKey(pending, options.todosCompleted === true));
  const name = options.threadName?.trim();
  return name ? `${title}${LEAD_SEPARATOR}${name}` : title;
}

/** 没有待确认的合成通知：纯信息，同一对话共用一个 tag，新的替换旧的。 */
export function infoOptions(threadId: string) {
  return threadId ? { ...INFO_NOTIFY_KIND, tag: replyNotificationTag(threadId) } : INFO_NOTIFY_KIND;
}
