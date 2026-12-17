import { i18n } from "../../i18n";
import {
  approvalNotificationTag,
  planNotificationTag,
  questionNotificationTag,
} from "../../features/desktop-notification/pendingCardNotifications";
import {
  actionRequiredOptions,
  type ThreadNotifyKind,
} from "../../features/desktop-notification/actionRequiredOptions";
import { maybeShowMacAlertGuide } from "../../features/desktop-notification/macAlertGuide";
import {
  holdPendingConfirmation,
  scheduleTurnSummary,
} from "../../features/desktop-notification/turnSummaryNotifications";
import { planAnchorId } from "../../entities/chat/planAnchor";
import {
  DESKTOP_NOTIFY_KIND,
  sendBackgroundNotification,
  threadNotifyTarget,
} from "../../platform/notification";

const notifiedPrompts = new Set<string>();
const MAX_APPROVAL_DEDUPE = 256;

function markPrompt(key: string): boolean {
  if (!key || notifiedPrompts.has(key)) return false;
  notifiedPrompts.add(key);
  if (notifiedPrompts.size > MAX_APPROVAL_DEDUPE) {
    const oldest = notifiedPrompts.values().next().value;
    if (oldest) notifiedPrompts.delete(oldest);
  }
  return true;
}

const actionRequired = actionRequiredOptions;

/**
 * 所有对话类通知都带 thread target：点击系统卡片后由宿主拉回展示该对话的窗口并切页。
 * `dedupeKey` 必须是跨窗口稳定的事件 id——每个窗口都可能处理到同一事件。
 */
function notifyThread(
  threadId: string,
  title: string,
  body: string,
  dedupeKey: string,
  kind: ThreadNotifyKind,
): void {
  sendBackgroundNotification(title, body, threadId ? threadNotifyTarget(threadId) : undefined, {
    ...kind,
    dedupeKey: `${threadId}:${dedupeKey}`,
  });
  if (kind.kind === DESKTOP_NOTIFY_KIND.ACTION_REQUIRED) maybeShowMacAlertGuide();
}

export function notifyPendingApproval(
  threadId: string,
  approvalId: string,
  toolName: string,
): void {
  const key = `approval:${approvalId}`;
  if (!markPrompt(key)) return;
  const generic =
    i18n.t("permission.generic", { ns: "chat", defaultValue: "Action required" }) ||
    "Action required";
  notifyThread(
    threadId,
    generic,
    toolName || generic,
    key,
    actionRequired(approvalNotificationTag(approvalId)),
  );
}

export function notifyPendingQuestion(
  threadId: string,
  questionId: string,
  question: string,
): void {
  const key = `question:${questionId}`;
  if (!markPrompt(key)) return;
  notifyThread(
    threadId,
    i18n.t("plan.questionsTitle", { ns: "chat", defaultValue: "Input required" }) ||
      "Input required",
    question || "The Agent is waiting for your selection",
    key,
    actionRequired(questionNotificationTag(questionId)),
  );
}

/**
 * 方案确认：`await_user_confirm` 紧跟着就是 `done`，先挂起，由本轮收尾决定并入合成通知
 * 还是单独补弹（见 `turnSummaryNotifications`）。`planId` 为空时点击只切到对话。
 */
export function notifyPlanConfirmation(threadId: string, turnId: string, planId?: string): void {
  const key = `plan:${threadId}:${turnId}`;
  if (!markPrompt(key)) return;
  holdPendingConfirmation(threadId, {
    tag: planNotificationTag(threadId, turnId),
    title:
      i18n.t("plan.status.pendingConfirm", { ns: "chat", defaultValue: "Plan ready" }) ||
      "Plan ready",
    body:
      i18n.t("plan.notify.body", { ns: "chat", defaultValue: "Review and confirm the plan" }) ||
      "Review and confirm the plan",
    dedupeKey: `${threadId}:${key}`,
    anchorId: planId ? planAnchorId(planId) : undefined,
  });
}

/** 专注模式说明里约定的"与要求无关"的回复，见 sidecar `focus_prompt.py`。 */
const FOCUS_NO_ACTION_REPLY = "无需处理";
const FOCUS_NOTIFY_MAX_CHARS = 120;

/** 空回复或「无需处理」：通知与远程投送都不打扰。 */
export function isFocusNoActionReply(reply: string): boolean {
  const text = reply.trim();
  return !text || text.replace(/[。.!！\s]/g, "") === FOCUS_NO_ACTION_REPLY;
}

/**
 * 专注对话的回答：回复摘要后附本轮产物 / 待确认计数。「无需处理」且没有待确认时不打扰；
 * 有待确认时仍要发。同样先开晚到产物窗口，窗口结束才发。
 */
export function notifyFocusReply(
  threadId: string,
  reply: string,
  turnKey: string,
  anchorId?: string,
  threadName?: string,
): void {
  const text = isFocusNoActionReply(reply) ? "" : reply.trim();
  scheduleTurnSummary(threadId, turnKey, {
    anchorId,
    threadName,
    lead: {
      title: i18n.t("focus.notify.title", { ns: "chat", defaultValue: "Focus" }) || "Focus",
      text:
        text.length > FOCUS_NOTIFY_MAX_CHARS ? `${text.slice(0, FOCUS_NOTIFY_MAX_CHARS)}…` : text,
    },
  });
}

/**
 * 一轮（含它引出的后台子代理 / 后台终端唤醒轮）结束后的合成提醒：完成 + 产物数 + 待确认数合成一条；
 * 由调用方保证时机。先开晚到产物窗口，窗口内到的产物一并计入，窗口结束只发一条。
 * `anchorId` 为没有待确认时点击后滚到的位置（本轮最后的回复）。
 * `todosCompleted` 为本轮的待办清单是否全部完成，决定标题是「任务完成」还是「已回复」。
 * `context` 是对话名和本轮回复：标题写对话名，正文写回复第一行。
 */
export function notifyStreamCompleted(
  threadId: string,
  turnKey: string,
  anchorId?: string,
  todosCompleted = false,
  context: { threadName?: string; reply?: string } = {},
): void {
  scheduleTurnSummary(threadId, turnKey, { anchorId, todosCompleted, ...context });
}
