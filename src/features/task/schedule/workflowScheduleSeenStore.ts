/**
 * 定时工作流「看过」的时间（规则沿用原标题栏「定时」面板设计稿第 5 节；现供消息中心工作流条目：
 * 看过之后的新运行才列进「定时」页签）。
 *
 * - 按任务 id 记毫秒，按账号作用域持久化；多窗口共用一份，别的窗口写了就重读。
 * - 看过时写那次运行的结束时间（不是点击时刻）；第一次见到的任务写当时时刻，
 *   免得升级上来或刚设好定时就冒出一排蓝点。
 * - 消息中心里一条一条「知道了」记在 `ackedRuns`（见 `workflowRunAck.ts`，水位追上就删掉）。
 * - 不再定时或已删除的任务在同步时移除。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";
import { applyRunAck, type RunFinish } from "./workflowRunAck";

export type SeenAtMap = Readonly<Record<string, number>>;
/** 任务 id → 水位之后单独看过的 runId。 */
export type AckedRunsMap = Readonly<Record<string, readonly string[]>>;

interface WorkflowScheduleSeenState {
  seenAt: SeenAtMap;
  ackedRuns: AckedRunsMap;
  /** 记为看到 `atMs`（只往后挪，不会把已看过的变回新）。 */
  markSeen: (entries: Readonly<Record<string, number>>) => void;
  /** 把某任务的几次运行记为看过；`fresh` 是这个任务当前的新运行（算水位能推到哪用）。 */
  ackRuns: (taskId: string, runIds: readonly string[], fresh: readonly RunFinish[]) => void;
  /** 同步当前定时任务：没见过的记为 `nowMs`，不在列表里的移除。 */
  reconcile: (taskIds: readonly string[], nowMs: number) => void;
}

/** 读回来的值可能来自旧版本或被手改：只留「字符串 → 有限数字」。 */
function sanitize(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, number> = {};
  for (const [id, at] of Object.entries(value)) {
    if (typeof at === "number" && Number.isFinite(at)) out[id] = at;
  }
  return out;
}

function sanitizeAcked(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [id, runIds] of Object.entries(value)) {
    if (!Array.isArray(runIds)) continue;
    const kept = runIds.filter((runId): runId is string => typeof runId === "string");
    if (kept.length > 0) out[id] = kept;
  }
  return out;
}

function withAcked(current: AckedRunsMap, taskId: string, runIds: readonly string[]): AckedRunsMap {
  const before = current[taskId] ?? [];
  if (before.length === runIds.length && before.every((id, i) => id === runIds[i])) return current;
  const next: Record<string, readonly string[]> = { ...current };
  if (runIds.length > 0) next[taskId] = runIds;
  else delete next[taskId];
  return next;
}

/** 不在当前定时任务里的单记一并删掉。 */
export function pruneAcked(current: AckedRunsMap, taskIds: readonly string[]): AckedRunsMap {
  const wanted = new Set(taskIds);
  const stale = Object.keys(current).filter((id) => !wanted.has(id));
  if (stale.length === 0) return current;
  const next: Record<string, readonly string[]> = { ...current };
  for (const id of stale) delete next[id];
  return next;
}

export function mergeSeen(
  current: SeenAtMap,
  entries: Readonly<Record<string, number>>,
): SeenAtMap {
  let changed = false;
  const next: Record<string, number> = { ...current };
  for (const [id, at] of Object.entries(entries)) {
    if ((next[id] ?? Number.NEGATIVE_INFINITY) >= at) continue;
    next[id] = at;
    changed = true;
  }
  return changed ? next : current;
}

export function reconcileSeen(
  current: SeenAtMap,
  taskIds: readonly string[],
  nowMs: number,
): SeenAtMap {
  const wanted = new Set(taskIds);
  const next: Record<string, number> = {};
  let changed = false;
  for (const [id, at] of Object.entries(current)) {
    if (wanted.has(id)) next[id] = at;
    else changed = true;
  }
  for (const id of wanted) {
    if (next[id] !== undefined) continue;
    next[id] = nowMs;
    changed = true;
  }
  return changed ? next : current;
}

export const useWorkflowScheduleSeenStore = create<WorkflowScheduleSeenState>()(
  persist(
    (set) => ({
      seenAt: {},
      ackedRuns: {},
      markSeen: (entries) => set((state) => ({ seenAt: mergeSeen(state.seenAt, entries) })),
      ackRuns: (taskId, runIds, fresh) =>
        set((state) => {
          const current = { seenAt: state.seenAt[taskId], acked: state.ackedRuns[taskId] ?? [] };
          const next = applyRunAck(current, fresh, runIds);
          return {
            seenAt:
              next.seenAt === undefined
                ? state.seenAt
                : mergeSeen(state.seenAt, { [taskId]: next.seenAt }),
            ackedRuns: withAcked(state.ackedRuns, taskId, next.acked),
          };
        }),
      reconcile: (taskIds, nowMs) =>
        set((state) => ({
          seenAt: reconcileSeen(state.seenAt, taskIds, nowMs),
          ackedRuns: pruneAcked(state.ackedRuns, taskIds),
        })),
    }),
    {
      name: PERSIST_KEY.WORKFLOW_SCHEDULE_SEEN_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ seenAt: state.seenAt, ackedRuns: state.ackedRuns }),
      merge: (persisted, current) => {
        const saved = persisted as { seenAt?: unknown; ackedRuns?: unknown } | undefined;
        return {
          ...current,
          seenAt: sanitize(saved?.seenAt),
          ackedRuns: sanitizeAcked(saved?.ackedRuns),
        };
      },
    },
  ),
);

// 多窗口共用一份：一个窗口里看过，其他窗口的蓝点一起消失。
onScopedStorageChange(PERSIST_KEY.WORKFLOW_SCHEDULE_SEEN_V1, () => {
  void useWorkflowScheduleSeenStore.persist.rehydrate();
});
