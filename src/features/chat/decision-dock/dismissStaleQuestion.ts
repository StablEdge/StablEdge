/**
 * 崩溃重启后留下的密钥类提问：那一轮已经不在了，回答又不能转成消息，只能把这张卡标成失效，
 * 让它退出「待确认」。和 `submitQuestionAnswer` 失效分支写的是同一个字段，并落库。
 */
import { logger } from "../../../platform/log";
import { scheduleSave } from "../../../stores/chatPersistence";
import { useChatStore } from "../../../stores/chatStore";
import {
  questionNotificationTag,
  retractPendingCardNotification,
} from "../../desktop-notification/pendingCardNotifications";

const ANSWER_EXPIRED = "answerExpired";

export async function dismissStaleQuestion(
  threadId: string,
  segmentId: string,
  questionId: string,
): Promise<void> {
  const store = useChatStore;
  try {
    await store.getState().ensureThreadHydrated(threadId);
  } catch (error) {
    logger.error("Stale question not removed because history hydration failed:", error);
    return;
  }
  store.setState((s) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [threadId]: (s.segmentsByThread[threadId] ?? []).map((segment) =>
        segment.id === segmentId
          ? { ...segment, metadata: { ...segment.metadata, [ANSWER_EXPIRED]: true } }
          : segment,
      ),
    },
  }));
  scheduleSave(threadId, store.getState().segmentsByThread[threadId] ?? []);
  if (questionId) retractPendingCardNotification(questionNotificationTag(questionId), threadId);
}
