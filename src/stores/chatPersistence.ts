/**
 * 对话 segments 落盘（宿主 SQLite，经 THREAD_MESSAGES_SAVE 命令）。
 *
 * 两条互补的保存通道（按 thread 隔离，多 thread 并行流式互不取消）：
 * - `scheduleSave`：尾随防抖，用于收尾 / 编辑等"突发后静止"的场景；
 * - `scheduleStreamingSave`：节流，用于流式期间增量落盘——token 连续到达时
 *   防抖永不触发，节流保证最迟每个窗口保存一次，刷新 / 崩溃最多丢最后一个
 *   节流窗口的内容。
 * - `saveThreadNow`：立即保存（合并掉同 thread 未触发的防抖），用于 user turn
 *   写入后立刻持久化，避免刷新连用户消息都丢。
 *
 * 三条通道最终都进 `persist`：同 thread 写盘串行化，乐观并发的 revision 以宿主返回值
 * 为准（排队状态见 `chatSaveQueue`）。撤回 / 改发等截断历史的严格保存见 `chatSaveStrict`，
 * 与这里共用同一条串行通道。
 *
 * 每次写盘见 `chatSaveWrite`：优先增量，不能增量时完整保存；撞锁不退回完整保存。
 */
import { logger } from "../platform/log";
import type { ChatSegment } from "../entities/chat/types";
import {
  clearBlockedSaveLog,
  reportBlockedPartialSave,
  resetBlockedSaveLog,
} from "./chatSaveBlocked";
import { clearSaveBaselines, scopedThreadKey, type SavePayload } from "./chatSaveBaseline";
import { isThreadHydrated, revokeThreadHydration } from "./chatHydrationGate";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeToken,
  type AccountScopeToken,
} from "../platform/accountScope";
import { buildSavePayload, writeThreadSave } from "./chatSaveWrite";
import {
  inFlightSaves as _inFlightSaves,
  lastStreamSaveAtByThread as _lastStreamSaveAtByThread,
  registerQueuedSaveStarter,
  resetSaveQueue,
  saveQueueByThread as _saveQueueByThread,
  saveTimerByThread as _saveTimerByThread,
  streamTrailingByThread as _streamTrailingByThread,
} from "./chatSaveQueue";

export type { SavePayload } from "./chatSaveBaseline";
export { buildSavePayload } from "./chatSaveWrite";

/** 收尾 / 编辑场景的尾随防抖窗口（ms）。 */
const SAVE_DEBOUNCE_MS = 500;
/** 首次保存失败后的单次重试延时（ms）。 */
const SAVE_RETRY_DELAY_MS = 2000;
/**
 * 流式期间的节流保存间隔（ms）。取值权衡：太小会在长流中频繁触发 SQLite
 * 全量覆盖写；太大刷新后丢失窗口变长。2s 内的内容丢失可接受且写入压力可控。
 */
export const STREAM_SAVE_INTERVAL_MS = 2000;
/**
 * 看不见的对话的流式保存间隔（ms，Q-286 1c）。多路流同时跑时把增量保存从每路 2 s 一次放宽到 5 s，
 * 减轻 user.db 的写入争用；崩溃时后台对话最多丢 5 s 的流式内容，轮末和终止帧仍立即保存。
 */
export const STREAM_SAVE_BACKGROUND_INTERVAL_MS = 5000;

/** 按对话给出流式保存间隔；默认一律 2 s，启动时由后台流节流注入（backgroundStreamThrottle）。 */
let streamSaveIntervalFor: (threadId: string) => number = () => STREAM_SAVE_INTERVAL_MS;

export function setStreamSaveIntervalResolver(resolve: ((threadId: string) => number) | null) {
  streamSaveIntervalFor = resolve ?? (() => STREAM_SAVE_INTERVAL_MS);
}

type SaveFailureListener = (threadId: string, error: unknown) => void;
const _saveFailureListeners = new Set<SaveFailureListener>();

/**
 * 重试仍失败、保存放行已撤销时通知。此后该 thread 的保存全部被拦，内存里的内容
 * 只能靠下一次完整水合合并回库，所以订阅方必须让下次发送重新水合并提示用户。
 */
export function onThreadSaveFailed(listener: SaveFailureListener): () => void {
  _saveFailureListeners.add(listener);
  return () => _saveFailureListeners.delete(listener);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveWithRetry(
  threadId: string,
  payload: SavePayload,
  token: AccountScopeToken,
): Promise<void> {
  try {
    await writeThreadSave(threadId, payload, token);
  } catch (e) {
    if (!isCurrentAccountScopeToken(token)) return;
    logger.error("Failed to save messages, retrying:", e);
    await delay(SAVE_RETRY_DELAY_MS);
    if (!isCurrentAccountScopeToken(token)) return;
    try {
      await writeThreadSave(threadId, payload, token);
    } catch (e2) {
      revokeThreadHydration(threadId, token.generation);
      logger.error("Retry save failed; hydration authorization revoked:", e2);
      for (const listener of _saveFailureListeners) listener(threadId, e2);
    }
  }
}

function startSave(threadId: string, payload: SavePayload, token: AccountScopeToken): void {
  if (!isThreadHydrated(threadId)) {
    reportBlockedPartialSave(threadId);
    return;
  }
  clearBlockedSaveLog(threadId);
  const scopedKey = scopedThreadKey(threadId, token);
  const entry = { queued: null as SavePayload | null };
  _saveQueueByThread.set(scopedKey, entry);
  const pending = saveWithRetry(threadId, payload, token).finally(() => {
    _inFlightSaves.delete(pending);
    if (_saveQueueByThread.get(scopedKey) === entry) _saveQueueByThread.delete(scopedKey);
    if (entry.queued !== null && isCurrentAccountScopeToken(token)) {
      startSave(threadId, entry.queued, token);
    }
  });
  _inFlightSaves.add(pending);
}

registerQueuedSaveStarter(startSave);

function persist(threadId: string, segments: ChatSegment[], token: AccountScopeToken | null): void {
  if (!token || !isCurrentAccountScopeToken(token)) {
    logger.error(`[chat-persistence] blocked stale scope thread=${threadId}`);
    return;
  }
  if (!isThreadHydrated(threadId)) {
    reportBlockedPartialSave(threadId);
    return;
  }
  const payload = buildSavePayload(segments);
  const inFlight = _saveQueueByThread.get(scopedThreadKey(threadId, token));
  if (inFlight) {
    inFlight.queued = payload;
    return;
  }
  startSave(threadId, payload, token);
}

/**
 * 撤掉同 key 未触发的流式尾随保存。尾随定时器握着登记时的流式快照，调用方此刻传入的是
 * 更新的完整快照；不撤的话尾随保存晚到，会把收尾内容（endedAt、中断标记等）盖回旧样。
 */
function cancelStreamTrailing(scopedKey: string): void {
  const trailing = _streamTrailingByThread.get(scopedKey);
  if (!trailing) return;
  clearTimeout(trailing.timer);
  _streamTrailingByThread.delete(scopedKey);
}

/**
 * 尾随防抖保存：同 thread 连续调用只保留最后一次；不同 thread 互不影响。
 * 同时撤掉该 thread 未触发的流式尾随保存，免得旧快照晚于本次写盘。
 */
export function scheduleSave(threadId: string, segments: ChatSegment[]) {
  const token = captureAccountScopeToken();
  if (!token) return;
  const scopedKey = scopedThreadKey(threadId, token);
  cancelStreamTrailing(scopedKey);
  const prev = _saveTimerByThread.get(scopedKey);
  if (prev) clearTimeout(prev);
  _saveTimerByThread.set(
    scopedKey,
    setTimeout(() => {
      _saveTimerByThread.delete(scopedKey);
      persist(threadId, segments, token);
    }, SAVE_DEBOUNCE_MS),
  );
}

/** 立即保存：合并掉同 thread 未触发的防抖 timer 与流式尾随保存后同步发起一次落盘。 */
export function saveThreadNow(threadId: string, segments: ChatSegment[]): void {
  const token = captureAccountScopeToken();
  if (!token) return;
  const scopedKey = scopedThreadKey(threadId, token);
  cancelStreamTrailing(scopedKey);
  const prev = _saveTimerByThread.get(scopedKey);
  if (prev) {
    clearTimeout(prev);
    _saveTimerByThread.delete(scopedKey);
  }
  persist(threadId, segments, token);
}

/**
 * 流式节流保存：窗口外立即落盘；窗口内合并为一次尾随落盘（保存最新一次
 * 传入的 segments）。按 thread 隔离，多流并行互不串扰。
 */
export function scheduleStreamingSave(threadId: string, segments: ChatSegment[]): void {
  const token = captureAccountScopeToken();
  if (!token) return;
  const scopedKey = scopedThreadKey(threadId, token);
  const now = Date.now();
  const last = _lastStreamSaveAtByThread.get(scopedKey) ?? 0;
  const elapsed = now - last;
  const interval = streamSaveIntervalFor(threadId);
  if (elapsed >= interval) {
    _lastStreamSaveAtByThread.set(scopedKey, now);
    persist(threadId, segments, token);
    return;
  }
  const trailing = _streamTrailingByThread.get(scopedKey);
  if (trailing) {
    trailing.segments = segments;
    return;
  }
  const timer = setTimeout(() => {
    const entry = _streamTrailingByThread.get(scopedKey);
    _streamTrailingByThread.delete(scopedKey);
    _lastStreamSaveAtByThread.set(scopedKey, Date.now());
    if (entry) persist(threadId, entry.segments, token);
  }, interval - elapsed);
  _streamTrailingByThread.set(scopedKey, { timer, segments });
}

/**
 * 立刻落盘并等写完：撤掉该 thread 未触发的防抖 / 节流保存，按传入的 segments 写一次，
 * 再等这条对话的写盘（含排队的下一次）结束。用于宿主随后要从数据库读这条对话的场合。
 */
export async function flushThreadSave(threadId: string, segments: ChatSegment[]): Promise<void> {
  const token = captureAccountScopeToken();
  if (!token) return;
  const scopedKey = scopedThreadKey(threadId, token);
  cancelStreamTrailing(scopedKey);
  saveThreadNow(threadId, segments);
  while (_saveQueueByThread.has(scopedKey)) await Promise.allSettled([..._inFlightSaves]);
}

/** 该 thread 是否还有未触发的防抖 / 节流保存，或在途、排队中的写盘。 */
export function hasPendingThreadSave(threadId: string): boolean {
  const token = captureAccountScopeToken();
  if (!token) return false;
  const scopedKey = scopedThreadKey(threadId, token);
  return (
    _saveTimerByThread.has(scopedKey) ||
    _streamTrailingByThread.has(scopedKey) ||
    _saveQueueByThread.has(scopedKey)
  );
}

/** Account switch boundary: cancel queued work and wait for already-issued IPC to settle. */
export async function cancelAndDrainChatPersistence(): Promise<void> {
  resetChatPersistenceForTest();
  await Promise.allSettled([..._inFlightSaves]);
}

/** 仅测试用：清空所有 timer 与节流状态，保证用例之间互不串扰。 */
export function resetChatPersistenceForTest(): void {
  resetSaveQueue();
  clearSaveBaselines();
  resetBlockedSaveLog();
}
