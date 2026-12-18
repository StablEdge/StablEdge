/**
 * 完整水合：把整条历史读进 `segmentsByThread` 并放行保存（发送 / 审批 / 执行方案前调用）。
 *
 * 各批正文与 revision 同快照读出，完整性由 readThreadChunks 验证，未收齐的批次不进 store。
 *
 * 放行时用读出的段预置增量写盘基线（见 `chatSaveBaseline`），水合后第一次保存只发变化段，
 * 不再把整条对话重新拼成一份完整保存。基线只取库里读出的段，不含并回来的内存段：内存里
 * 比库新的段（在途流、保存失败未落盘的回复）正好是第一次增量要发的内容。旧格式迁移的
 * 对话库内不是段格式，不预置，第一次保存走完整保存。
 */
import { readThreadChunks } from "../readThreadChunks";
import { mergeHydrationTail } from "../mergeHydrationTail";
import type { ChatState } from "../chatState";
import { scheduleSave } from "../chatPersistence";
import {
  dropThreadSaveBaseline,
  scopedThreadKey,
  seedThreadSaveBaseline,
} from "../chatSaveBaseline";
import { cancelPendingSaveTimers } from "../chatSaveQueue";
import { isThreadHydrated, markThreadHydrated } from "../chatHydrationGate";
import { settleParsedHistory, type SettledHistory } from "../loadedTurnSettle";
import { awaitUntimedSettings } from "../../features/chat/decision-card/approvalOverdue";
import type { ChatGet, ChatSet } from "./actionTypes";
import { scopedLoadKey } from "./threadLoadAction";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";

const hydrationLoads = new Map<string, Promise<void>>();
const historyUses = new WeakMap<object, number>();

/** 即使水合命中快路径，也要让在途回收知道这份历史刚被写操作借用。 */
export function historyUseVersion(segments: object): number {
  return historyUses.get(segments) ?? 0;
}

export function resetThreadHydrationFlights(): void {
  hydrationLoads.clear();
}

/** 当前账号作用域下，这条对话的完整水合是否正在进行（完成后会合并内存并补存）。 */
export function isThreadHydrating(threadId: string): boolean {
  return hydrationLoads.has(scopedLoadKey(threadId, currentAccountScopeGeneration()));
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
  const { segments, unsaved } = mergeHydrationTail(history.segments, current, "thread");
  // 即使在途尾巴已全部入库、不必补存，也不能让读库期间排队的局部快照在放行后写出。
  const token = captureAccountScopeToken();
  if (token) cancelPendingSaveTimers(scopedThreadKey(threadId, token));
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
    const current = state.segmentsByThread[threadId];
    if (current) historyUses.set(current, historyUseVersion(current) + 1);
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
      const snapshot = await readThreadChunks(threadId, generation);
      if (!snapshot || !isCurrentAccountScopeGeneration(generation)) return;
      const history = settleParsedHistory(threadId, snapshot.rows);
      if (!history.migrated && history.segments.length !== snapshot.rows.length) {
        throw new Error("THREAD_HYDRATION_INCOMPLETE");
      }
      commitHydratedHistory(set, get, threadId, history, snapshot.revision, generation);
    })().finally(() => {
      if (hydrationLoads.get(loadKey) === pending) hydrationLoads.delete(loadKey);
    });
    hydrationLoads.set(loadKey, pending);
    return pending;
  };
}
