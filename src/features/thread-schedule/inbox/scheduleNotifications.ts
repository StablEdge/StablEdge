/**
 * 定时运行结束的系统通知（方案 §8「通知」）：规则同 `turnSummaryNotifications`——
 * 一般结果只在对话所属窗口不在前台时提醒（`backgroundOnly`，由宿主按归属窗口判断）；
 * `needs_attention`（等你处理）与 `skipped`（已错过）不管是否在前台都提醒。
 *
 * 触发点只有一个：`thread_schedule_run_changed` 进入终态且仍未读（见 `useThreadScheduleInboxSync`）。
 * 定时轮的通用「任务完成」通知在 `streamEnd` 里已跳过（`isScheduledTaskTurn`），F1 投递器不发通知。
 * 每条 run 只通知一次：本窗口按 run id 记账；多窗口由宿主按 `dedupeKey` 只弹一张。
 */
import type { TFunction } from "i18next";
import type {
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import { i18n } from "../../../i18n";
import {
  retractDesktopNotification,
  sendBackgroundNotification,
  sendDesktopNotification,
  threadNotifyTarget,
} from "../../../platform/notification";
import {
  actionRequiredOptions,
  INFO_NOTIFY_KIND,
} from "../../desktop-notification/actionRequiredOptions";
import { maybeShowMacAlertGuide } from "../../desktop-notification/macAlertGuide";
import { NOTIFY_TOPIC } from "../../os-notify/osNotifyConstants";
import {
  NOTIFIED_RUNS_MAX,
  RUN_ALWAYS_NOTIFY_STATUSES,
  RUN_NOTIFY_DEDUPE_PREFIX,
  RUN_NOTIFY_STATUSES,
  RUN_STATUS,
  SCHEDULE_I18N_NS,
} from "./constants";
import { hardExceptionKindLabel } from "../hardExceptionText";

/** 已通知过的 run（插入顺序即时间顺序，超出上限丢最早的）。 */
const notifiedRuns = new Set<string>();

function remember(runId: string): void {
  notifiedRuns.add(runId);
  if (notifiedRuns.size <= NOTIFIED_RUNS_MAX) return;
  const oldest = notifiedRuns.values().next().value;
  if (oldest !== undefined) notifiedRuns.delete(oldest);
}

/** 这条变化是不是「运行结束、等用户看」：终态、未读、不是用户亲手停下的。 */
export function isRunFinishedUnread(payload: ThreadScheduleRunChangedPayload): boolean {
  return payload.unread && RUN_NOTIFY_STATUSES.includes(payload.status);
}

/** 该运行落在哪个对话：执行对话优先，没有（如已错过）时回到来源对话。 */
export function runThreadId(
  run: Pick<ThreadScheduleRunDto, "exec_thread_id" | "source_thread_id">,
) {
  return run.exec_thread_id ?? run.source_thread_id;
}

export function runNotifyTag(runId: string): string {
  return `${RUN_NOTIFY_DEDUPE_PREFIX}${runId}`;
}

/** 被拦下的硬例外 kind → 可读名（与确认卡同一套文案，闭集外的显示「其他」）。 */
export function attentionReasonText(reasons: readonly string[], t: TFunction): string {
  return reasons
    .map((kind) => hardExceptionKindLabel(t, kind))
    .join(t("threadSchedule.attention.separator", { ns: SCHEDULE_I18N_NS }));
}

function notifyBody(status: string, run: ThreadScheduleRunDto | undefined, t: TFunction): string {
  if (status === RUN_STATUS.NEEDS_ATTENTION && run && run.attention_reason.length > 0) {
    const reasons = attentionReasonText(run.attention_reason, t);
    return t("threadSchedule.notify.needs_attention.bodyWith", { ns: SCHEDULE_I18N_NS, reasons });
  }
  if (status === RUN_STATUS.SUCCEEDED && run?.summary) return run.summary;
  return t(`threadSchedule.notify.${status}.body`, { ns: SCHEDULE_I18N_NS });
}

/**
 * 运行结束时通知一次。`run` 是收件箱里读到的同一条记录（取标题、摘要、被拦清单），
 * 读不到时用通用标题。返回是否发出。
 */
export function notifyRunFinished(
  payload: ThreadScheduleRunChangedPayload,
  run: ThreadScheduleRunDto | undefined,
): boolean {
  if (!isRunFinishedUnread(payload) || notifiedRuns.has(payload.run_id)) return false;
  remember(payload.run_id);
  const t = i18n.t.bind(i18n) as TFunction;
  const name = run?.title_snapshot || t("threadSchedule.notify.untitled", { ns: SCHEDULE_I18N_NS });
  const title = t(`threadSchedule.notify.${payload.status}.title`, { ns: SCHEDULE_I18N_NS, name });
  const body = notifyBody(payload.status, run, t);
  const target = threadNotifyTarget(runThreadId(payload));
  const dedupeKey = runNotifyTag(payload.run_id);
  if (RUN_ALWAYS_NOTIFY_STATUSES.includes(payload.status)) {
    const attention = payload.status === RUN_STATUS.NEEDS_ATTENTION;
    const kind = attention ? actionRequiredOptions(dedupeKey) : INFO_NOTIFY_KIND;
    // 等你处理的归「需要你处理」，其余归「定时与任务」（系统通知方案第 5 节）。
    const topic = attention ? NOTIFY_TOPIC.ACTION : NOTIFY_TOPIC.TASK;
    void sendDesktopNotification(title, body, target, { ...kind, dedupeKey, topic });
    if (attention) maybeShowMacAlertGuide();
    return true;
  }
  sendBackgroundNotification(title, body, target, {
    ...INFO_NOTIFY_KIND,
    dedupeKey,
    topic: NOTIFY_TOPIC.TASK,
  });
  return true;
}

/** 已读后撤回常驻的「等你处理」通知（只撤本窗口发过的）。 */
export function retractRunNotification(payload: ThreadScheduleRunChangedPayload): void {
  if (payload.unread || payload.status !== RUN_STATUS.NEEDS_ATTENTION) return;
  if (!notifiedRuns.has(payload.run_id)) return;
  void retractDesktopNotification(
    runNotifyTag(payload.run_id),
    threadNotifyTarget(runThreadId(payload)),
  );
}

/** 切换账号 / 测试：清空已通知记账。 */
export function resetScheduleNotifications(): void {
  notifiedRuns.clear();
}
