/**
 * 「我派出的任务被接受、交回、拒绝」系统通知的内容、发送和收回。
 *
 * 标题按本机这条任务的负责人名字和界面语言写，正文是任务标题（被拒绝时接上对方填的原因）；本机
 * 找不到这条任务时退回 UB 下发的标题和正文。点击通知打开待办页并选中这条任务；找不到任务，或宿主
 * 带目标发送失败时，退化成不带目标再发一次，点击只把窗口拉回前台。
 * 是否只在后台弹、算哪一类，按统一规则（`collab/colleague-notify`）。
 */
import type { IssueRecord } from "../../../generated/commands";
import { i18n } from "../../../i18n";
import { logger } from "../../../platform/log";
import {
  retractDesktopNotification,
  sendDesktopNotification,
  type DesktopNotifyTarget,
} from "../../../platform/notification";
import { issueNotifyTarget } from "../../collab/colleague-notify/issueNotifyTarget";
import {
  COLLEAGUE_NOTIFY_EVENT,
  type ColleagueNotifyEvent,
} from "../../collab/colleague-notify/notifyRules";
import { colleagueToastOptions } from "../../collab/colleague-notify/toastOptions";
import { ISSUE_I18N_NS } from "../constants";
import { COLLEAGUE_ROLE } from "./constants";
import { colleagueInfoOf } from "./kindGuards";
import type { SentTaskNotice } from "./sentTaskNotice";

/** 通知标题的 i18n 键（pages 命名空间），带 `name` 插值。 */
export const SENT_TASK_NOTIFY_TITLE_KEY: Readonly<Partial<Record<string, string>>> = {
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_ACCEPTED]: "issues.colleague.notify.accepted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_SUBMITTED]: "issues.colleague.notify.submitted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED]: "issues.colleague.notify.declined",
};
/** 拿不到负责人名字时标题里用的称呼。 */
export const SENT_TASK_NOTIFY_FALLBACK_NAME_KEY = "issues.colleague.notify.fallbackName";
/** 带目标发送失败后退化重发时记日志用的码。 */
export const SENT_TASK_TOAST_TARGET_REJECTED = "SENT_TASK_TOAST_TARGET_REJECTED";

const TOAST_TAG_PREFIX = "colleague-task";
const TAG_SEPARATOR = ":";
/** 正文里任务标题和原因之间的分隔。 */
const BODY_SEPARATOR = " · ";

/** 通知中心标识：按通知 id，收回时用同一个值。 */
export function sentTaskToastTag(notificationId: string): string {
  return [TOAST_TAG_PREFIX, notificationId].join(TAG_SEPARATOR);
}

/** 多窗口去重：同一条通知的同一个 revision 只弹一次。 */
export function sentTaskToastDedupeKey(notificationId: string, revision: number): string {
  return [TOAST_TAG_PREFIX, notificationId, String(revision)].join(TAG_SEPARATOR);
}

/** 本机里我派出去的、对应这条转发的任务；没有返回 null。 */
export function findSentIssue(
  issues: readonly IssueRecord[],
  shareUuid: string,
): IssueRecord | null {
  const match = issues.find((issue) => {
    const info = colleagueInfoOf(issue);
    return info?.shareUuid === shareUuid && info.role === COLLEAGUE_ROLE.assigner;
  });
  return match ?? null;
}

function titleOf(event: ColleagueNotifyEvent, name: string): string {
  const key = SENT_TASK_NOTIFY_TITLE_KEY[event];
  if (!key) return "";
  const shownName = name || i18n.t(SENT_TASK_NOTIFY_FALLBACK_NAME_KEY, { ns: ISSUE_I18N_NS });
  return i18n.t(key, { ns: ISSUE_I18N_NS, name: shownName });
}

export interface SentTaskToastText {
  title: string;
  body: string;
}

export function sentTaskToastText(
  notice: SentTaskNotice,
  issue: IssueRecord | null,
): SentTaskToastText {
  if (!issue) {
    return { title: notice.title || titleOf(notice.event, ""), body: notice.body };
  }
  const name = colleagueInfoOf(issue)?.assigneeDisplay.trim() ?? "";
  const reason = notice.event === COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED ? notice.reason : null;
  return {
    title: titleOf(notice.event, name),
    body: [issue.title, reason].filter(Boolean).join(BODY_SEPARATOR),
  };
}

/** 点击后要打开的目标：本机有这条任务才有。 */
export function sentTaskToastTarget(issue: IssueRecord | null): DesktopNotifyTarget | undefined {
  return issue ? issueNotifyTarget(issue.id) : undefined;
}

export async function sendSentTaskToast(
  notice: SentTaskNotice,
  issue: IssueRecord | null,
): Promise<boolean> {
  const { title, body } = sentTaskToastText(notice, issue);
  const options = colleagueToastOptions(notice.event, {
    tag: sentTaskToastTag(notice.id),
    dedupeKey: sentTaskToastDedupeKey(notice.id, notice.revision),
  });
  const target = sentTaskToastTarget(issue);
  if (await sendDesktopNotification(title, body, target, options)) return true;
  if (!target) return false;
  logger.error(
    `[${SENT_TASK_TOAST_TARGET_REJECTED}] sent-task toast with issue target failed; resending without target`,
  );
  return sendDesktopNotification(title, body, undefined, options);
}

export function retractSentTaskToast(
  notificationId: string,
  target: DesktopNotifyTarget | undefined,
): void {
  void retractDesktopNotification(sentTaskToastTag(notificationId), target);
}
