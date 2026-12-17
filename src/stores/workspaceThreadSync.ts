import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../platform/accountScope";
import { WORKSPACE_SYNC_DEBOUNCE_MS } from "./workspaceSyncConstants";

/** 目标工作区；`null` = 全局模式。 */
export type ThreadSyncTarget = string | null;
export type ThreadSyncApply = (target: ThreadSyncTarget) => Promise<void>;

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface PendingSync {
  target: ThreadSyncTarget;
  apply: ThreadSyncApply;
  timer: ReturnType<typeof setTimeout>;
  waiters: Waiter[];
}

interface SyncedState {
  target: ThreadSyncTarget;
  generation: number;
}

// 上次已推给宿主的目标；账号代际变了或推送失败都视为未同步。
let synced: SyncedState | null = null;
let pending: PendingSync | null = null;
// 推送串行化：上一次还在飞时不让下一次越过它到达宿主。
let tail: Promise<void> = Promise.resolve();

function isSynced(target: ThreadSyncTarget): boolean {
  return (
    synced !== null &&
    synced.target === target &&
    isCurrentAccountScopeGeneration(synced.generation)
  );
}

async function runSync(batch: PendingSync): Promise<void> {
  if (isSynced(batch.target)) return;
  const generation = currentAccountScopeGeneration();
  synced = null;
  await batch.apply(batch.target);
  synced = { target: batch.target, generation };
}

function flush(): void {
  const batch = pending;
  if (!batch) return;
  pending = null;
  const run = tail.then(() => runSync(batch));
  tail = run.catch(() => undefined);
  run.then(
    () => batch.waiters.forEach((waiter) => waiter.resolve()),
    (error: unknown) => batch.waiters.forEach((waiter) => waiter.reject(error)),
  );
}

/**
 * 请求把活动工作区切到 `target`。
 *
 * 目标与上次成功推送一致（且账号代际未变）时直接返回；否则去抖后只执行窗口内最后一次，
 * 窗口内所有调用方共享最后一次的结果。
 */
export function requestThreadWorkspaceSync(
  target: ThreadSyncTarget,
  apply: ThreadSyncApply,
): Promise<void> {
  if (!pending && isSynced(target)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const waiters = pending?.waiters ?? [];
    if (pending) clearTimeout(pending.timer);
    waiters.push({ resolve, reject });
    pending = { target, apply, waiters, timer: setTimeout(flush, WORKSPACE_SYNC_DEBOUNCE_MS) };
  });
}

/** 活动工作区被别的入口改动（手动切换、打开、删除项目）后调用，下次对话切换必定重推。 */
export function invalidateThreadWorkspaceSync(): void {
  synced = null;
}

/** 仅测试用：清空模块级状态，避免用例间残留。 */
export function resetThreadWorkspaceSyncForTests(): void {
  if (pending) clearTimeout(pending.timer);
  pending = null;
  synced = null;
  tail = Promise.resolve();
}
