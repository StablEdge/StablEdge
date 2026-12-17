import type { ChatSegment, HistoryEntry } from "../../../entities/chat/types";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { saveThreadNow, scheduleStreamingSave } from "../../../stores/chatPersistence";
import { buildHistoryFromSegments, normalizeLoadedSegments } from "../../../stores/historyBuilder";
import { markThreadHydrated } from "../../../stores/chatHydrationGate";
import { TASK_BUILDER_THREAD_PREFIX } from "../constants";

export function taskBuilderThreadId(taskId: string, sessionId?: string): string {
  return sessionId
    ? `${TASK_BUILDER_THREAD_PREFIX}${taskId}-${sessionId}`
    : `${TASK_BUILDER_THREAD_PREFIX}${taskId}`;
}

export async function ensureTaskBuilderThread(threadId: string, title: string): Promise<string> {
  await invokeCmd(CMD.THREAD_CREATE, {
    id: threadId,
    title: title.trim() || "Task Builder",
    workspaceUuid: null,
    hidden: true,
    scopeToken: requireAccountScopeToken(),
  });
  markThreadHydrated(threadId);
  return threadId;
}

export async function loadTaskBuilderSegments(threadId: string): Promise<ChatSegment[]> {
  const raw = await invokeCmd(CMD.THREAD_MESSAGES_LOAD, { threadId });
  if (!raw) {
    markThreadHydrated(threadId);
    return [];
  }
  try {
    const { segments } = normalizeLoadedSegments(threadId, raw);
    markThreadHydrated(threadId);
    return segments;
  } catch (error) {
    logger.warn("task builder messages JSON is invalid; using empty history:", error);
    return [];
  }
}

export function buildTaskBuilderHistory(segments: ChatSegment[]): HistoryEntry[] {
  return buildHistoryFromSegments(segments);
}

export function saveTaskBuilderSegments(
  threadId: string,
  segments: ChatSegment[],
  streaming: boolean,
): void {
  if (streaming) {
    scheduleStreamingSave(threadId, segments);
  } else {
    saveThreadNow(threadId, segments);
  }
}
