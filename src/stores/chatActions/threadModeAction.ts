import { createChatScopedId } from "../chatIds";
import { DRAFT_THREAD_MODE_KEY, type ChatState } from "../chatState";
import type { PendingCacheBoundary, UiChatMode } from "../../entities/chat/types";
import { createDabErrorDetail, LOCAL_ERROR_CODE } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { DRAFT_FOCUS_KEY, useFocusStore } from "../../features/focus/focusStore";
import type { ChatGet, ChatSet } from "./actionTypes";
import {
  emptyUsageScope,
  fetchActiveHarnessPlan,
  findActiveHarnessPlan,
  modeSignature,
  _modeTransitionByThread,
} from "./threadActionSupport";

export const MODE_SWITCH_ERROR_CODE = LOCAL_ERROR_CODE.MODE_SWITCH_FAILED;

/**
 * 以下 message 只进 `detail.message`（日志与用户主动复制的错误详情），不在界面上展示；
 * 错误条文案由 `errors.codes.modeSwitchFailed` 提供。用英文是为了日志检索口径统一。
 */
const MODE_SWITCH_DIAGNOSTIC = {
  FALLBACK: "mode switch did not take effect",
  HARNESS_NOT_ABANDONED: "complex task still active and abandon was not confirmed",
  THREAD_MISSING: "mode switch target thread not found",
} as const;

async function complexStillActive(get: ChatGet, threadId: string): Promise<boolean> {
  if (get().streamingByThread[threadId]) return true;
  if (findActiveHarnessPlan(get().segmentsByThread[threadId] || [])) return true;
  return Boolean(await fetchActiveHarnessPlan(threadId));
}

export function createSetThreadMode(set: ChatSet, get: ChatGet): ChatState["setThreadMode"] {
  return async (threadId, mode, options) => {
    const modeKey = threadId ?? DRAFT_THREAD_MODE_KEY;
    const previousMode = get().modeByThread[modeKey] ?? "agent";
    if (previousMode === mode) return true;
    if (useFocusStore.getState().sessionByThread[threadId ?? DRAFT_FOCUS_KEY]) {
      logger.warn(`[mode] 专注进行中，拒绝切换模式 thread=${modeKey}`);
      return false;
    }
    if (!threadId) {
      set((s) => ({
        modeByThread: { ...s.modeByThread, [modeKey]: mode },
        explicitModeByThread: { ...s.explicitModeByThread, [modeKey]: true },
      }));
      return true;
    }

    const staged = get().stagedModeByThread?.[threadId];
    const fromMode = staged?.fromMode ?? previousMode;
    let abandonConfirmed = staged?.abandonConfirmed ?? false;
    if (mode !== fromMode && fromMode === "complex" && !abandonConfirmed) {
      if (await complexStillActive(get, threadId)) {
        if (!(await options?.confirmAbandonActiveHarness?.())) return false;
        abandonConfirmed = true;
      }
      if ((get().modeByThread[threadId] ?? "agent") !== previousMode) return false;
    }

    set((s) => {
      const { [threadId]: _dropped, ...restStaged } = s.stagedModeByThread ?? {};
      return {
        modeByThread: { ...s.modeByThread, [threadId]: mode },
        explicitModeByThread: { ...s.explicitModeByThread, [threadId]: true },
        stagedModeByThread:
          mode === fromMode
            ? restStaged
            : { ...restStaged, [threadId]: { fromMode, abandonConfirmed } },
      };
    });
    return true;
  };
}

function reportModeSwitchFailure(set: ChatSet, threadId: string, error: unknown) {
  const detail = createDabErrorDetail(
    MODE_SWITCH_ERROR_CODE,
    error instanceof Error ? error.message : MODE_SWITCH_DIAGNOSTIC.FALLBACK,
    { retryable: true },
  );
  set((s) => ({
    errorNoticeByThread: withErrorNotice(s.errorNoticeByThread, { threadId, detail }),
  }));
}

/**
 * 发送前落地暂存的模式切换：按需放弃旧 Complex 任务、建立缓存边界并开启新用量段。
 * 调用方保证此时没有在途流。返回 false 时本次发送应中止，暂存保留以便重发。
 */
export async function commitStagedModeSwitch(
  set: ChatSet,
  get: ChatGet,
  threadId: string,
  mode: UiChatMode,
): Promise<boolean> {
  const staged = get().stagedModeByThread?.[threadId];
  if (!staged) return true;
  if (_modeTransitionByThread.has(threadId)) return false;
  const scopeToken = requireAccountScopeToken();

  _modeTransitionByThread.add(threadId);
  set((s) => ({
    modeTransitioningByThread: { ...s.modeTransitioningByThread, [threadId]: true },
  }));
  try {
    if (staged.fromMode === "complex") {
      const activePlan =
        findActiveHarnessPlan(get().segmentsByThread[threadId] || []) ??
        (await fetchActiveHarnessPlan(threadId));
      if (activePlan) {
        if (!staged.abandonConfirmed) throw new Error(MODE_SWITCH_DIAGNOSTIC.HARNESS_NOT_ABANDONED);
        await get().abandonHarness(threadId, activePlan);
      }
    }

    const currentThread = get().threads.find((thread) => thread.id === threadId);
    if (!currentThread) {
      throw new Error(`${MODE_SWITCH_DIAGNOSTIC.THREAD_MISSING} thread=${threadId}`);
    }
    const boundary: PendingCacheBoundary & { modeSignature: string; usageSegmentId: string } = {
      reason: "mode_switch",
      modeSignature: modeSignature(mode),
      usageSegmentId: createChatScopedId("usage-segment"),
      baseCacheEpoch: Math.max(1, currentThread.cacheEpoch ?? 1),
      fromMode: staged.fromMode,
      toMode: mode,
    };
    set((s) => {
      const { [threadId]: _committed, ...restStaged } = s.stagedModeByThread ?? {};
      const previousUsage = s.contextUsageByThread[threadId];
      return {
        threads: s.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                structureFingerprint: "",
                usageSegmentId: boundary.usageSegmentId,
                modeSignature: boundary.modeSignature,
              }
            : thread,
        ),
        contextUsageByThread: {
          ...s.contextUsageByThread,
          [threadId]: {
            currentSegmentId: boundary.usageSegmentId,
            modeSignature: boundary.modeSignature,
            currentSegment: emptyUsageScope(),
            lifetime: previousUsage?.lifetime ?? emptyUsageScope(),
          },
        },
        stagedModeByThread: restStaged,
        pendingModeBoundaryByThread: { ...s.pendingModeBoundaryByThread, [threadId]: boundary },
      };
    });
    // 本次请求自身携带边界；落盘只为流开始前崩溃也能恢复，失败不阻断发送。
    await invokeCmd(CMD.THREAD_UPDATE, {
      request: {
        id: threadId,
        structureFingerprint: "",
        cacheMetadata: { cache_boundary_pending: JSON.stringify(boundary) },
      },
      scopeToken,
    }).catch((error: unknown) => {
      logger.warn(`[mode] 模式边界持久化失败，仍随本次请求下发 thread=${threadId}:`, error);
    });
    return true;
  } catch (error) {
    logger.warn(`[mode] 发送前模式切换失败 thread=${threadId}:`, error);
    reportModeSwitchFailure(set, threadId, error);
    return false;
  } finally {
    _modeTransitionByThread.delete(threadId);
    set((s) => ({
      modeTransitioningByThread: { ...s.modeTransitioningByThread, [threadId]: false },
    }));
  }
}
