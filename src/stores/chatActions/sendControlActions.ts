import type { ChatState } from "../chatState";
import { logger } from "../../platform/log";
import { sidecarFetch, SidecarHttpError } from "../../platform/sidecar";
import { scheduleSave } from "../chatPersistence";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { flushStreamText } from "../streamHandlers/streamTextBuffer";
import { flushToolDelta } from "../streamHandlers/streamToolDeltaBuffer";
import { flushSubagentText } from "../streamHandlers/streamSubagentTextBuffer";
import {
  patchHarnessProjection,
  projectionFromEvent,
  projectionFromSnapshot,
} from "../streamHandlers/streamHarness";
import { abortMissedStream, reconcileMissedAbort, requestAbortStream } from "./streamRecovery";
import type { ChatGet, ChatSet } from "./actionTypes";

async function postHarnessAbandon(
  threadId: string,
  planId: string,
  revision: number,
): Promise<Record<string, unknown>> {
  return sidecarFetch<Record<string, unknown>>("/api/v1/agent/harness/abandon", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ thread_id: threadId, plan_id: planId, revision }),
  });
}

type ControlActions = Pick<ChatState, "stopStreaming" | "abandonHarness">;

export function createSendControlActions(set: ChatSet, get: ChatGet): ControlActions {
  return {
    stopStreaming: (threadId, reason) => {
      const tid = typeof threadId === "string" ? threadId : get().activeThreadId;
      if (!tid) return;
      useQueuedMessageStore.getState().setPaused(tid, true);
      const runtime = get().streamingByThread[tid];
      if (runtime) {
        const { streamId } = runtime;
        void requestAbortStream(streamId, tid, reason)
          .then((result) => {
            // 未命中：宿主没有这条流，不会再有终止帧，立即对账而不是等 90s 看门狗。
            if (abortMissedStream(result)) return reconcileMissedAbort(streamId, tid, set, get);
            return false;
          })
          .catch((err) =>
            logger.warn(`[stop] 取消或对账失败 thread=${tid} stream=${streamId}: ${String(err)}`),
          );
      } else {
        logger.warn(`[stop] 无在途流可取消 thread=${tid}`);
      }
      flushStreamText(tid);
      flushToolDelta(tid);
      flushSubagentText(tid);
      scheduleSave(tid, get().segmentsByThread[tid] || []);
    },

    abandonHarness: async (threadId, plan) => {
      const runtime = plan.harnessResume;
      if (!runtime?.resumable) return;
      try {
        let result: Record<string, unknown>;
        try {
          result = await postHarnessAbandon(threadId, runtime.planId, runtime.revision);
        } catch (error) {
          if (!(error instanceof SidecarHttpError) || error.category !== "harness_stale_revision") {
            throw error;
          }
          const active = await sidecarFetch<Record<string, unknown> | null>(
            `/api/v1/agent/harness/active/${encodeURIComponent(threadId)}`,
          );
          const refreshed = active ? projectionFromSnapshot(active) : null;
          if (refreshed && refreshed.planId !== runtime.planId) {
            set((state) => ({
              segmentsByThread: {
                ...state.segmentsByThread,
                [threadId]: (state.segmentsByThread[threadId] || []).map((segment) => {
                  const storedPlan = segment.metadata?.plan as
                    | { plan_id?: string; harnessResume?: typeof refreshed }
                    | undefined;
                  if (segment.segType !== "plan" || storedPlan?.plan_id !== runtime.planId) {
                    return segment;
                  }
                  return {
                    ...segment,
                    metadata: {
                      ...(segment.metadata || {}),
                      plan: {
                        ...storedPlan,
                        plan_id: refreshed.planId,
                        harnessResume: refreshed,
                      },
                    },
                  };
                }),
              },
            }));
            throw new Error("活动 Complex 计划已变化，请重新确认后再切换模式", {
              cause: error,
            });
          }
          if (!refreshed) {
            result = {
              plan_id: runtime.planId,
              revision: runtime.revision,
              lifecycle: "abandoned",
              resumable: false,
            };
          } else if (!refreshed.resumable) {
            result = active as Record<string, unknown>;
          } else {
            set((state) => ({
              segmentsByThread: {
                ...state.segmentsByThread,
                [threadId]: patchHarnessProjection(
                  state.segmentsByThread[threadId] || [],
                  refreshed,
                ),
              },
            }));
            result = await postHarnessAbandon(threadId, runtime.planId, refreshed.revision);
          }
        }
        const projection = projectionFromEvent(result);
        if (!projection) throw new Error("Harness abandon 返回缺少权威 projection");
        set((state) => ({
          segmentsByThread: {
            ...state.segmentsByThread,
            [threadId]: patchHarnessProjection(state.segmentsByThread[threadId] || [], projection),
          },
        }));
      } catch (error) {
        logger.warn(`[harness] 权威放弃失败 thread=${threadId}:`, error);
        throw error;
      } finally {
        scheduleSave(threadId, get().segmentsByThread[threadId] || []);
      }
    },
  };
}
