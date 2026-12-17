/**
 * 重启后孤儿子代理卡片的自动收尾（V2-9）。
 *
 * 宿主或 sidecar 重启后，库里还停在 running 的子代理卡片没人再发 worker_done。对话历史载入完成、
 * 或这条对话的流结束时，向 sidecar 对账：主流不在、子图与后台任务表里也没有它的，收尾为已中止。
 * 只看已载入的尾页里有没有没结束的卡片，没有就不发请求；有才完整水合后改库。
 */
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import {
  canonicalSegments,
  probeWorkerLiveness,
  saveThread,
  settleWorkerCancelled,
  unfinishedWorkerIds,
} from "./workerLiveness";

const MESSAGE_LOAD_STATUS_LOADED = "loaded";

const inflight = new Map<string, Promise<string[]>>();

function skipThread(threadId: string): boolean {
  const state = useChatStore.getState();
  // 子代理实况线程只在内存里、由父线程的流写入，不在这里对账。
  return Boolean(state.streamingByThread[threadId] || state.subagentTabs?.[threadId]);
}

function visibleSegments(threadId: string) {
  const state = useChatStore.getState();
  return state.segmentsByThread[threadId] ?? state.renderPagesByThread[threadId]?.segments ?? [];
}

async function reconcile(threadId: string): Promise<string[]> {
  if (skipThread(threadId)) return [];
  const visible = unfinishedWorkerIds(visibleSegments(threadId));
  if (visible.length === 0) return [];
  const liveness = await probeWorkerLiveness(threadId);
  if (!liveness || liveness.streamActive) return [];
  if (visible.every((id) => liveness.alive.has(id))) return [];
  const segments = await canonicalSegments(threadId);
  // 水合期间用户可能已经发了新的一轮：交给那一轮的流，结束时再对账。
  if (!segments || skipThread(threadId)) return [];
  const settled = unfinishedWorkerIds(segments).filter(
    (id) => !liveness.alive.has(id) && settleWorkerCancelled(threadId, id),
  );
  if (settled.length > 0) saveThread(threadId);
  return settled;
}

/** 对账一条对话；同一对话同时只跑一次。返回被收尾的子任务 id。 */
export function reconcileOrphanedWorkers(threadId: string): Promise<string[]> {
  const existing = inflight.get(threadId);
  if (existing) return existing;
  const pending = reconcile(threadId).finally(() => inflight.delete(threadId));
  inflight.set(threadId, pending);
  return pending;
}

function runQuietly(threadId: string): void {
  reconcileOrphanedWorkers(threadId).catch((error: unknown) =>
    logger.warn("orphan subagent reconcile failed:", error),
  );
}

/** 历史载入完成与流结束时对账；返回卸载函数。 */
export function installOrphanWorkerReconcile(): () => void {
  for (const [threadId, status] of Object.entries(
    useChatStore.getState().messageLoadStatusByThread,
  )) {
    if (status === MESSAGE_LOAD_STATUS_LOADED) runQuietly(threadId);
  }
  return useChatStore.subscribe((state, previous) => {
    if (state.messageLoadStatusByThread !== previous.messageLoadStatusByThread) {
      for (const [threadId, status] of Object.entries(state.messageLoadStatusByThread)) {
        if (
          status === MESSAGE_LOAD_STATUS_LOADED &&
          previous.messageLoadStatusByThread[threadId] !== MESSAGE_LOAD_STATUS_LOADED
        ) {
          runQuietly(threadId);
        }
      }
    }
    if (state.streamingByThread !== previous.streamingByThread) {
      for (const [threadId, streaming] of Object.entries(previous.streamingByThread)) {
        if (streaming && !state.streamingByThread[threadId]) runQuietly(threadId);
      }
    }
  });
}
