/**
 * 完整水合：把整条历史读进 `segmentsByThread` 并放行保存（发送 / 审批 / 执行方案前调用）。
 *
 * 读库前后各取一次页的 revision，两次一致才认读出的正文与该 revision 对应；不一致说明读的
 * 过程中库被写过，重读一次，仍不一致就失败、不放行。
 *
 * 放行时用读出的段预置增量写盘基线（见 `chatSaveBaseline`），水合后第一次保存只发变化段，
 * 不再把整条对话重新拼成一份完整保存。基线只取库里读出的段，不含并回来的内存段：内存里
 * 比库新的段（在途流、保存失败未落盘的回复）正好是第一次增量要发的内容。旧格式迁移的
 * 对话库内不是段格式，不预置，第一次保存走完整保存。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { scheduleSave } from "../chatPersistence";
import { dropThreadSaveBaseline, seedThreadSaveBaseline } from "../chatSaveBaseline";
import { isThreadHydrated, markThreadHydrated } from "../chatHydrationGate";
import { readSettledHistory, type SettledHistory } from "../loadedTurnSettle";
import { awaitUntimedSettings } from "../../features/chat/decision-card/approvalOverdue";
import type { ChatGet, ChatSet } from "./actionTypes";
import { loadPage, mergeSegments, scopedLoadKey } from "./threadLoadAction";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";

/** 读库期间 revision 变化时最多读几遍。 */
const HYDRATION_MAX_ATTEMPTS = 2;

const hydrationLoads = new Map<string, Promise<void>>();

export function resetThreadHydrationFlights(): void {
  hydrationLoads.clear();
}

/** 当前账号作用域下，这条对话的完整水合是否正在进行（完成后会合并内存并补存）。 */
export function isThreadHydrating(threadId: string): boolean {
  return hydrationLoads.has(scopedLoadKey(threadId, currentAccountScopeGeneration()));
}

function hasUnsavedSegments(persisted: ChatSegment[], current: ChatSegment[]): boolean {
  if (current.length === 0) return false;
  const byId = new Map(persisted.map((segment) => [segment.id, segment]));
  return current.some((segment) => {
    const stored = byId.get(segment.id);
    return !stored || JSON.stringify(stored) !== JSON.stringify(segment);
  });
}

/** 读出的完整历史写进 store、放行保存并预置增量基线；全部同步完成，期间不会插进别的写盘。 */
function commitHydratedHistory(
  set: ChatSet,
  get: ChatGet,
  threadId: string,
  history: SettledHistory,
  revision: number,
  generation: number,
): void {
  // 内存里比库新的片段（保存失败后未落盘的回复、在途流）以内存为准合并，并补存回库。
  const current = get().segmentsByThread[threadId] ?? [];
  const segments = mergeSegments(history.segments, current);
  const unsaved = hasUnsavedSegments(history.segments, current);
  set((state) => ({
    segmentsByThread: { ...state.segmentsByThread, [threadId]: segments },
    hydratedRevisionByThread: {
      ...state.hydratedRevisionByThread,
      [threadId]: revision,
    },
  }));
  markThreadHydrated(threadId, revision, generation);
  if (history.migrated) dropThreadSaveBaseline(threadId);
  else seedThreadSaveBaseline(threadId, history.segments, revision, history.isVerbatim);
  if (history.migrated || unsaved) scheduleSave(threadId, segments);
}

export function createEnsureThreadHydrated(
  set: ChatSet,
  get: ChatGet,
): ChatState["ensureThreadHydrated"] {
  return (threadId) => {
    const generation = currentAccountScopeGeneration();
    const loadKey = scopedLoadKey(threadId, generation);
    const state = get();
    if (
      Object.hasOwn(state.hydratedRevisionByThread ?? {}, threadId) &&
      isThreadHydrated(threadId)
    ) {
      return Promise.resolve();
    }
    const existing = hydrationLoads.get(loadKey);
    if (existing) return existing;
    const pending = (async () => {
      // 先读卡片限时设置，补收尾才能把过了截止时间的确认卡记为过期；读不到不阻塞、不判。
      await awaitUntimedSettings();
      for (let attempt = 0; attempt < HYDRATION_MAX_ATTEMPTS; attempt += 1) {
        const before = await loadPage(threadId);
        const raw = await invokeCmd(CMD.THREAD_MESSAGES_LOAD, { threadId });
        const history = readSettledHistory(threadId, raw);
        const after = await loadPage(threadId);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        const lastAttempt = attempt === HYDRATION_MAX_ATTEMPTS - 1;
        if (before.revision !== after.revision && !lastAttempt) continue;
        if (before.revision !== after.revision) {
          throw new Error("THREAD_HYDRATION_REVISION_CHANGED");
        }
        // 旧格式拆分后片段数本就多于宿主按原始条目计的 totalCount，只校验标准格式。
        if (!history.migrated && history.segments.length !== after.totalCount) {
          throw new Error("THREAD_HYDRATION_INCOMPLETE");
        }
        commitHydratedHistory(set, get, threadId, history, after.revision, generation);
        return;
      }
    })().finally(() => {
      if (hydrationLoads.get(loadKey) === pending) hydrationLoads.delete(loadKey);
    });
    hydrationLoads.set(loadKey, pending);
    return pending;
  };
}
