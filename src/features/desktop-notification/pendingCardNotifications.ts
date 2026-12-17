import { retractDesktopNotification, threadNotifyTarget } from "../../platform/notification";
import { resolvePendingConfirmation } from "./turnSummaryNotifications";

/**
 * 等用户处理的卡片（审批 / 提问 / 方案确认）对应的系统通知标识。
 *
 * 发送与撤回必须用同一个 tag：宿主按「tag + 对话 id（group）」找到那张常驻的系统卡片。
 * tag 只取卡片自己的 id，不同卡片互不覆盖；对话 id 由 target 带过去作 group。
 */
export const PENDING_CARD_TAG_PREFIX = {
  APPROVAL: "approval",
  QUESTION: "question",
  PLAN: "plan",
} as const;

const TAG_SEPARATOR = ":";

export function approvalNotificationTag(approvalId: string): string {
  return `${PENDING_CARD_TAG_PREFIX.APPROVAL}${TAG_SEPARATOR}${approvalId}`;
}

export function questionNotificationTag(questionId: string): string {
  return `${PENDING_CARD_TAG_PREFIX.QUESTION}${TAG_SEPARATOR}${questionId}`;
}

/** 方案确认没有独立 id，按「对话 + 产出方案的那一轮」定位。 */
export function planNotificationTag(threadId: string, turnId: string): string {
  return `${PENDING_CARD_TAG_PREFIX.PLAN}${TAG_SEPARATOR}${threadId}${TAG_SEPARATOR}${turnId}`;
}

/**
 * 卡片已在应用内处理：撤回常驻的系统通知（best-effort，不等待结果）。
 * 卡片若并入了本轮合成通知，其名下待确认全部处理完时一并撤回那条。
 */
export function retractPendingCardNotification(tag: string, threadId: string | null): void {
  if (!tag) return;
  void retractDesktopNotification(tag, threadId ? threadNotifyTarget(threadId) : undefined);
  resolvePendingConfirmation(tag, threadId);
}
