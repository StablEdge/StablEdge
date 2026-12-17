import { logger } from "../../../platform/log";
import type { ChatErrorNotice } from "../../../stores/chatState";

/** 日志里 message 的最大字符数；完整原文只在用户主动复制 / 下载的错误详情里。 */
export const CHAT_ERROR_LOG_MESSAGE_MAX_CHARS = 300;
/** 同一对话同一错误码在此窗口内只记一次，避免重试 / 重渲染刷屏 host.log。 */
export const CHAT_ERROR_LOG_DEDUP_WINDOW_MS = 30_000;
export const CHAT_ERROR_LOG_TAG = "[chat:error-notice]";
const TRUNCATED_SUFFIX = "…";
const DEDUP_KEY_SEPARATOR = "\u0000";

type NoticeMap = Readonly<Record<string, ChatErrorNotice | undefined>>;

export interface ChatErrorNoticeLogEntry {
  threadId: string;
  code: string;
  known: boolean;
  retryable: boolean | null;
  requestId: string | null;
  streamId: string;
  message: string;
}

export function truncateLogMessage(message: string): string {
  if (message.length <= CHAT_ERROR_LOG_MESSAGE_MAX_CHARS) return message;
  return `${message.slice(0, CHAT_ERROR_LOG_MESSAGE_MAX_CHARS)}${TRUNCATED_SUFFIX}`;
}

export function toChatErrorNoticeLogEntry(
  threadId: string,
  notice: ChatErrorNotice,
): ChatErrorNoticeLogEntry {
  return {
    threadId,
    code: notice.detail.code,
    known: notice.decision.known,
    retryable: notice.detail.retryable,
    requestId: notice.detail.requestId,
    streamId: notice.streamId,
    message: truncateLogMessage(notice.detail.message),
  };
}

/**
 * 比较前后两份 `errorNoticeByThread`，为新出现 / 被替换的错误条各打一条 warn（经
 * `logger` 脱敏后落 host.log）。按 threadId+code 在窗口内去重；`now` 可注入以便测试。
 */
export function createChatErrorNoticeLogger(now: () => number = Date.now) {
  const lastLoggedAt = new Map<string, number>();

  function pruneExpired(at: number) {
    for (const [key, loggedAt] of lastLoggedAt) {
      if (at - loggedAt >= CHAT_ERROR_LOG_DEDUP_WINDOW_MS) lastLoggedAt.delete(key);
    }
  }

  return function logChanges(next: NoticeMap, previous: NoticeMap) {
    if (next === previous) return;
    const at = now();
    pruneExpired(at);
    for (const [threadId, notice] of Object.entries(next)) {
      if (!notice || notice === previous[threadId]) continue;
      const key = `${threadId}${DEDUP_KEY_SEPARATOR}${notice.detail.code}`;
      if (lastLoggedAt.has(key)) continue;
      lastLoggedAt.set(key, at);
      logger.warn(CHAT_ERROR_LOG_TAG, toChatErrorNoticeLogEntry(threadId, notice));
    }
  };
}
