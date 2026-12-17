/**
 * 对话写盘的进程内排队状态：防抖 / 节流计时器，以及同 thread 在途写盘与其后合并的最新一份 payload。
 *
 * 从 `chatPersistence` 拆出，让撤回等严格保存（`chatSaveStrict`）与常规保存共用同一条串行通道：
 * `chatPersistence` 在大量测试里被整体 mock，严格保存不能依赖它（同 `chatSaveBaseline` 的做法）。
 *
 * 同 thread 写盘必须串行：乐观并发的 revision 由宿主在写盘成功后返回，下一笔写盘要等上一笔
 * 返回才知道 expectedRevision。在途期间到来的请求只保留最新一份，上一笔返回后补一次。
 */
import type { ChatSegment } from "../entities/chat/types";
import { isCurrentAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import type { SavePayload } from "./chatSaveBaseline";

export interface QueuedSave {
  queued: SavePayload | null;
}

export interface StreamTrailingSave {
  timer: ReturnType<typeof setTimeout>;
  segments: ChatSegment[];
}

type QueuedSaveStarter = (threadId: string, payload: SavePayload, token: AccountScopeToken) => void;

export const saveTimerByThread = new Map<string, ReturnType<typeof setTimeout>>();
export const streamTrailingByThread = new Map<string, StreamTrailingSave>();
export const lastStreamSaveAtByThread = new Map<string, number>();
export const saveQueueByThread = new Map<string, QueuedSave>();
export const inFlightSaves = new Set<Promise<void>>();

let _queuedSaveStarter: QueuedSaveStarter | null = null;

/** `chatPersistence` 加载时登记：独占写盘结束后，用它补写期间排队的最新一份。 */
export function registerQueuedSaveStarter(starter: QueuedSaveStarter): void {
  _queuedSaveStarter = starter;
}

/** 撤掉该 thread 未触发的防抖 / 节流保存（不写盘）。 */
export function cancelPendingSaveTimers(scopedKey: string): void {
  const debounce = saveTimerByThread.get(scopedKey);
  if (debounce) {
    clearTimeout(debounce);
    saveTimerByThread.delete(scopedKey);
  }
  const trailing = streamTrailingByThread.get(scopedKey);
  if (trailing) {
    clearTimeout(trailing.timer);
    streamTrailingByThread.delete(scopedKey);
  }
}

/**
 * 占住该 thread 的写盘通道执行 `work`：先撤掉未触发的防抖 / 节流保存（`work` 写的是更新的一份），
 * 等在途写盘与排队的下一次全部结束，再执行；期间到来的常规保存排在其后，结束后补写最新一份。
 */
export async function runExclusiveSave<T>(
  threadId: string,
  scopedKey: string,
  token: AccountScopeToken,
  work: () => Promise<T>,
): Promise<T> {
  cancelPendingSaveTimers(scopedKey);
  // 判断与占位之间不能有 await，否则常规保存可能插进来并行写盘。
  while (saveQueueByThread.has(scopedKey)) await Promise.allSettled([...inFlightSaves]);
  const entry: QueuedSave = { queued: null };
  saveQueueByThread.set(scopedKey, entry);
  const run = work();
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  inFlightSaves.add(settled);
  try {
    return await run;
  } finally {
    inFlightSaves.delete(settled);
    if (saveQueueByThread.get(scopedKey) === entry) saveQueueByThread.delete(scopedKey);
    if (entry.queued !== null && isCurrentAccountScopeToken(token)) {
      _queuedSaveStarter?.(threadId, entry.queued, token);
    }
  }
}

/** 清空全部计时器与排队状态（账号切换 / 测试）；在途写盘由调用方另行等待。 */
export function resetSaveQueue(): void {
  for (const timer of saveTimerByThread.values()) clearTimeout(timer);
  saveTimerByThread.clear();
  for (const { timer } of streamTrailingByThread.values()) clearTimeout(timer);
  streamTrailingByThread.clear();
  lastStreamSaveAtByThread.clear();
  saveQueueByThread.clear();
}
