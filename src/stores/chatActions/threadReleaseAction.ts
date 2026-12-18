/**
 * 释放已水合对话的全量历史，回到"打开了但没发过消息"的状态：只留尾页渲染页，下次发送 /
 * 审批 / 执行方案时再按需完整水合。
 *
 * 发送前的完整水合会把整条历史搬进内存，且此前从不释放：本次运行里发过消息的对话越多，
 * JS 堆越大。视图都不再用它时由 `features/chat/keep-alive` 延时调用这里。
 *
 * 只在内存与库一致时释放：水合放行有效（落盘失败会撤销放行，那时内存是唯一副本）、没有
 * 未完成的落盘、库里的修订号等于最后一次确认落盘的修订号。流式、模式切换中、有运行中的
 * 后台子代理或进行中的 Complex 任务时，内存里的段还会被继续写，暂不释放。
 *
 * 子代理实况线程只在这一轮已结束（ended）或已交付等续聊（idle）时释放；运行中、等主 Agent
 * 回答时还在写。释放后记一笔「已释放」，后续 worker 帧先从库里读回历史再放行保存，见
 * `streamSubagent.reviveReleasedSubagentThread`。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { isSubagentThreadId } from "../../entities/chat/types";
import type { SubagentTabMeta } from "../../entities/chat/workerTypes";
import { workersOf } from "../../entities/chat/workerGroupGuard";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";
import { logger } from "../../platform/log";
import type { ChatState } from "../chatState";
import { hasPendingThreadSave } from "../chatPersistence";
import { dropThreadSaveBaseline, matchesSavedHistory, scopedThreadKey } from "../chatSaveBaseline";
import { cancelPendingSaveTimers } from "../chatSaveQueue";
import { isTurnWithdrawalPending } from "../turnWithdrawalStore";
import { historyUseVersion, isThreadHydrating } from "./threadHydrateAction";
import {
  getThreadHydratedRevision,
  isThreadHydrated,
  markThreadReleased,
  revokeThreadHydration,
} from "../chatHydrationGate";
import { WORKER_PHASE_ENDED, WORKER_PHASE_IDLE } from "../streamHandlers/streamSubagentDialog";
import type { ChatGet, ChatSet } from "./actionTypes";
import { findActiveHarnessPlan } from "./threadActionSupport";
import { loadPage } from "./threadLoadAction";

export type ThreadReleaseResult = "released" | "busy" | "skipped";

function hasRunningWorker(segments: ChatSegment[]): boolean {
  return segments.some((segment) => {
    if (segment.segType !== "worker_group") return false;
    return workersOf(segment.metadata?.workerGroup).some(
      (worker) => worker.status === "running" || worker.status === "pending",
    );
  });
}

/** 子代理这一轮已经不再写实况：结束了，或已交付等续聊（续聊会另发 worker_spawned）。 */
function isSubagentSettled(tab: SubagentTabMeta | undefined): boolean {
  return tab?.phase === WORKER_PHASE_ENDED || tab?.phase === WORKER_PHASE_IDLE;
}

/** 暂时不能释放（稍后再试）返回 "busy"；不需要或不应释放返回 "skipped"。 */
function releaseBlocker(state: ChatState, threadId: string): ThreadReleaseResult | null {
  const segments = state.segmentsByThread[threadId];
  if (!segments) return "skipped";
  const subagentTab = state.subagentTabs?.[threadId];
  // 没有标签状态的子线程不知道这一轮是否还在写，不动。
  if (!subagentTab && isSubagentThreadId(threadId)) return "skipped";
  if (!isThreadHydrated(threadId)) return "skipped";
  if (subagentTab && !isSubagentSettled(subagentTab)) return "busy";
  // 从未确认落盘过（修订号未知）时内存是唯一可信副本。
  if (typeof getThreadHydratedRevision(threadId) !== "number") return "busy";
  if (
    state.streamingByThread[threadId] ||
    isThreadHydrating(threadId) ||
    isTurnWithdrawalPending(threadId) ||
    state.messageLoadStatusByThread[threadId] === "loading" ||
    state.renderPagesByThread[threadId]?.loadingEarlier ||
    state.stagedModeByThread?.[threadId] ||
    state.pendingModeBoundaryByThread?.[threadId] ||
    state.modeTransitioningByThread?.[threadId] ||
    hasPendingThreadSave(threadId) ||
    hasRunningWorker(segments) ||
    findActiveHarnessPlan(segments)
  ) {
    return "busy";
  }
  return null;
}

export function createReleaseThreadHistory(
  set: ChatSet,
  get: ChatGet,
): ChatState["releaseThreadHistory"] {
  return async (threadId, canRelease) => {
    const generation = currentAccountScopeGeneration();
    const token = captureAccountScopeToken();
    if (!token || (canRelease && !canRelease())) return "skipped";
    const blocked = releaseBlocker(get(), threadId);
    if (blocked) return blocked;
    const savedRevision = getThreadHydratedRevision(threadId);
    const original = get().segmentsByThread[threadId];
    const before = get().renderPagesByThread[threadId];
    const version = historyUseVersion(original);
    // 老子线程的水合状态由 worker 管理，只有主对话要求精确的按段写盘基线。
    if (
      !get().subagentTabs?.[threadId] &&
      (typeof savedRevision !== "number" || !matchesSavedHistory(threadId, original, savedRevision))
    ) {
      return "busy";
    }
    let page: Awaited<ReturnType<typeof loadPage>>;
    try {
      page = await loadPage(threadId);
    } catch (error) {
      logger.warn("[chat] release history: tail page load failed", error);
      return "busy";
    }
    if (!isCurrentAccountScopeGeneration(generation)) return "skipped";
    if (canRelease && !canRelease()) return "skipped";
    if (
      get().segmentsByThread[threadId] !== original ||
      get().renderPagesByThread[threadId] !== before ||
      historyUseVersion(original) !== version
    )
      return "busy";
    // 取页期间可能又发了消息、又落了盘：以取页后的状态重新判断。
    const again = releaseBlocker(get(), threadId);
    if (again) return again;
    if (
      typeof savedRevision !== "number" ||
      getThreadHydratedRevision(threadId) !== savedRevision ||
      page.revision !== savedRevision ||
      (!get().subagentTabs?.[threadId] && !matchesSavedHistory(threadId, original, savedRevision))
    ) {
      return "busy";
    }
    cancelPendingSaveTimers(scopedThreadKey(threadId, token));
    revokeThreadHydration(threadId, generation);
    if (get().subagentTabs?.[threadId]) markThreadReleased(threadId, generation);
    // 增量基线持有整条对话的段引用，和写权限一起清掉。
    dropThreadSaveBaseline(threadId);
    set((state) => {
      const segmentsByThread = { ...state.segmentsByThread };
      delete segmentsByThread[threadId];
      const hydratedRevisionByThread = { ...state.hydratedRevisionByThread };
      delete hydratedRevisionByThread[threadId];
      return {
        segmentsByThread,
        hydratedRevisionByThread,
        renderPagesByThread: {
          ...state.renderPagesByThread,
          [threadId]: {
            segments: page.segments,
            hasMoreBefore: page.hasMore,
            minSeqNo: page.minSeqNo,
            maxSeqNo: page.maxSeqNo,
            totalCount: page.totalCount,
            revision: page.revision,
            loadingEarlier: false,
          },
        },
        messageLoadStatusByThread: { ...state.messageLoadStatusByThread, [threadId]: "loaded" },
      };
    });
    return "released";
  };
}
