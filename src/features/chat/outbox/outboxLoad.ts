/**
 * 打开对话时取回宿主里的「未发出」条目（Q-286-3），并收尾上次运行留下的 pending。
 *
 * pending 而不是本次运行发出的，说明上次在送达确认前退出或崩溃：
 * - 历史里有同 id 的用户段、后面已有助手输出：其实已送达，静默删掉；
 * - 否则撤回那条孤立的用户段（连同空的助手占位）并落盘，条目按 failed（原因「应用退出前
 *   没能确认送达」）显示。都不自动重发，和排队消息重启后暂停一致。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeToken,
  type AccountScopeToken,
} from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { scheduleSave } from "../../../stores/chatPersistence";
import { truncateRenderPage } from "../../../stores/chatActions/turnHistory";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { OUTBOX_INTERRUPTED_CODE, OUTBOX_STATUS } from "./constants";
import { listOutboxEntries } from "./outboxApi";
import {
  deleteOutboxItemOnHost,
  isSessionOutboxId,
  markOutboxItemFailedOnHost,
} from "./outboxSend";
import {
  isOutboxLoaded,
  outboxItemsFor,
  outboxKey,
  useOutboxStore,
  type OutboxItem,
} from "./outboxStore";

const loading = new Set<string>();

function isEmptyPlaceholder(segment: ChatSegment): boolean {
  return (
    segment.role === "assistant" && segment.segType === "assistant_final" && !segment.content.trim()
  );
}

/** 用户段之后是否已有助手输出（空的助手占位不算）。 */
export function wasDelivered(segments: readonly ChatSegment[], id: string): boolean {
  const user = segments.find((segment) => segment.id === id && segment.role === "user");
  if (!user) return false;
  return segments.some(
    (segment) =>
      segment.seqNo > user.seqNo && segment.role !== "user" && !isEmptyPlaceholder(segment),
  );
}

/** 去掉孤立的用户段：同 turn 的段，以及它之后的空助手占位。 */
export function withoutOrphanTurns(
  segments: ChatSegment[],
  ids: ReadonlySet<string>,
): ChatSegment[] {
  const orphans = segments.filter((segment) => ids.has(segment.id) && segment.role === "user");
  if (orphans.length === 0) return segments;
  const turnIds = new Set(orphans.map((segment) => segment.turnId));
  const firstSeq = Math.min(...orphans.map((segment) => segment.seqNo));
  return segments.filter(
    (segment) =>
      !turnIds.has(segment.turnId) && !(segment.seqNo > firstSeq && isEmptyPlaceholder(segment)),
  );
}

async function settleStalePending(
  threadId: string,
  stale: OutboxItem[],
  scopeToken: AccountScopeToken,
): Promise<OutboxItem[]> {
  await useChatStore.getState().ensureThreadHydrated(threadId);
  if (!isCurrentAccountScopeToken(scopeToken)) return [];
  const segments = useChatStore.getState().segmentsByThread[threadId] || [];
  const failed: OutboxItem[] = [];
  for (const item of stale) {
    if (wasDelivered(segments, item.id)) {
      void deleteOutboxItemOnHost(item.id, scopeToken);
      continue;
    }
    failed.push({ ...item, status: OUTBOX_STATUS.FAILED, errorCode: OUTBOX_INTERRUPTED_CODE });
    void markOutboxItemFailedOnHost(item.id, OUTBOX_INTERRUPTED_CODE, scopeToken);
  }
  const orphanIds = new Set(failed.map((item) => item.id));
  const kept = withoutOrphanTurns(segments, orphanIds);
  if (kept.length !== segments.length) {
    const keep = new Set(kept);
    useChatStore.setState((s) => ({
      segmentsByThread: { ...s.segmentsByThread, [threadId]: kept },
      ...truncateRenderPage(s, threadId, (segment) => keep.has(segment)),
    }));
    scheduleSave(threadId, kept);
  }
  return failed;
}

/** 宿主结果与本次运行的内存条目合并：本次发出的以内存为准（已送达 / 已删的不再带回）。 */
function mergeWithSession(threadId: string, fromHost: OutboxItem[]): OutboxItem[] {
  const local = outboxItemsFor(useOutboxStore.getState(), threadId);
  const localIds = new Set(local.map((item) => item.id));
  const restored = fromHost.filter((item) => !localIds.has(item.id) && !isSessionOutboxId(item.id));
  return [...restored, ...local].sort((a, b) => a.createdAtMs - b.createdAtMs);
}

/** 每个对话每个账号代次只取一次；失败只记日志，下次打开再取。 */
export async function loadThreadOutbox(threadId: string): Promise<void> {
  const key = outboxKey(threadId);
  if (isOutboxLoaded(threadId) || loading.has(key)) return;
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  loading.add(key);
  try {
    const { items, brokenIds } = await listOutboxEntries(threadId, scopeToken);
    if (!isCurrentAccountScopeToken(scopeToken)) return;
    for (const id of brokenIds) void deleteOutboxItemOnHost(id, scopeToken);
    const earlier = items.filter((item) => !isSessionOutboxId(item.id));
    const stale = earlier.filter((item) => item.status === OUTBOX_STATUS.PENDING);
    const settled = stale.length ? await settleStalePending(threadId, stale, scopeToken) : [];
    if (!isCurrentAccountScopeToken(scopeToken)) return;
    const shown = [...earlier.filter((item) => item.status === OUTBOX_STATUS.FAILED), ...settled];
    useOutboxStore.getState().replace(threadId, mergeWithSession(threadId, shown));
    const queue = useQueuedMessageStore.getState();
    if (shown.length && queue.queueByThread[threadId]?.length) queue.setPaused(threadId, true);
  } catch (error) {
    logger.warn(`[outbox] 取未发出消息失败 thread=${threadId}`, error);
  } finally {
    loading.delete(key);
  }
}

export function resetOutboxLoadForTests(): void {
  loading.clear();
}
