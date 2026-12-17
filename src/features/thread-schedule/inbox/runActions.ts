/**
 * 收件箱与列表上的跳转动作：跳转来源对话、打开执行对话、「在本对话继续」，以及
 * 「运行结束时对话正摆在前台就直接已读」。
 *
 * 「在本对话继续」只把一条普通用户消息**预填**进输入框，由用户自己发送：这一轮是有人值守的
 * 普通轮（不带 `systemOrigin` / unattended），被拦下的硬例外按正常流程弹卡。这里绝不发送。
 */
import type {
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import { i18n } from "../../../i18n";
import { requestChatPage } from "../../../stores/chatPageRequestStore";
import { THREAD_SWITCH_REASON } from "../../../stores/chatActions/threadSwitchConstants";
import { useChatStore } from "../../../stores/chatStore";
import { queueComposerInsert } from "../../chat/composerInsert";
import { isThreadDisplayed } from "../../desktop-notification/displayedThreadsReport";
import { RUN_FINISHED_STATUSES, SCHEDULE_I18N_NS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { attentionReasonText, runThreadId } from "./scheduleNotifications";

/** 回到对话页并切到该对话（不在标签栏时由 `switchThread` 打开）。 */
export function openScheduleThread(threadId: string): void {
  requestChatPage(false);
  useChatStore.getState().switchThread(threadId, THREAD_SWITCH_REASON.SCHEDULE_INBOX);
}

/** 打开执行对话，并把这条记录标为已读。 */
export function openRunThread(run: ThreadScheduleRunDto): void {
  openScheduleThread(runThreadId(run));
  if (run.unread) void useScheduleInboxStore.getState().markRead([run.id]);
}

/** 预填进输入框的那句话：「继续刚才定时任务中被拦下的步骤：…」。 */
export function continuePrompt(run: ThreadScheduleRunDto): string {
  const t = i18n.t.bind(i18n);
  const reasons = attentionReasonText(run.attention_reason, t);
  return reasons
    ? t("threadSchedule.continue.prefill", { ns: SCHEDULE_I18N_NS, reasons })
    : t("threadSchedule.continue.prefillPlain", { ns: SCHEDULE_I18N_NS });
}

/** 「在本对话继续」：打开执行对话，预填一条普通用户消息，不发送。 */
export function continueInThread(run: ThreadScheduleRunDto): void {
  const threadId = runThreadId(run);
  openScheduleThread(threadId);
  queueComposerInsert(threadId, continuePrompt(run));
  if (run.unread) void useScheduleInboxStore.getState().markRead([run.id]);
}

function windowFocused(): boolean {
  return typeof document !== "undefined" && document.hasFocus();
}

/**
 * 运行结束、仍未读，而它的对话此刻正在本窗口前台展示：直接标为已读。返回是否标了。
 */
export function markReadIfDisplayed(payload: ThreadScheduleRunChangedPayload): boolean {
  if (!payload.unread || !RUN_FINISHED_STATUSES.includes(payload.status)) return false;
  if (!windowFocused() || !isThreadDisplayed(runThreadId(payload))) return false;
  void useScheduleInboxStore.getState().markRead([payload.run_id]);
  return true;
}
