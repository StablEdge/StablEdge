/**
 * 打开即已读（F14，Q113：打开或显式 read 才算已读）：消息浮层里打开一条通知详情、打开同事会话时调用。
 *
 * - 只发未读的 id（unreadRules：撤回的不算未读，不发也不扣角标）；一批 id 只发一个请求（PATCH op=read，经 `markRead`）。
 * - 同一条在飞行中时不重复发：再次请求它的调用方等同一个结果（同事详情「先标已读 → 再拉详情」仍成立）。
 * - 乐观更新：先把这些条目的 read_at 写成本地时间戳、unreadCount 减去条数，蓝点和角标立刻回落；
 *   成功后由 `markRead` 用宿主快照替换。
 * - 失败：只回滚仍是本次乐观值的条目（期间到达的快照为准）；返回首次结果，同时在后台隔
 *   READ_ON_OPEN_RETRY_DELAY_MS 静默重试，最多 READ_ON_OPEN_RETRY_LIMIT 次，仍失败就保持未读。
 *   请求走 silent：不切 busy、不写错误码、不弹 toast。
 * - 不碰 category / state：待处理（isPendingAction）与已读互不影响。
 */
import { READ_ON_OPEN_RETRY_DELAY_MS, READ_ON_OPEN_RETRY_LIMIT } from "./constants";
import { useNotificationStore } from "./notificationStore";
import { isNotificationUnread } from "./unreadRules";

/** 飞行中的 id → 首次请求的结果。重试结束才移除，重试期间同一条不会被再发。 */
const inFlight = new Map<string, Promise<boolean>>();

function unreadIds(ids: readonly string[]): string[] {
  const unread = new Set(
    useNotificationStore
      .getState()
      .items.filter(isNotificationUnread)
      .map((entry) => entry.id),
  );
  return ids.filter((id) => unread.has(id));
}

function applyOptimistic(ids: readonly string[], stamp: string): void {
  const targets = new Set(ids);
  useNotificationStore.setState((state) => ({
    items: state.items.map((entry) =>
      targets.has(entry.id) ? { ...entry, read_at: stamp } : entry,
    ),
    unreadCount: Math.max(0, state.unreadCount - ids.length),
  }));
}

function rollback(ids: readonly string[], stamp: string): void {
  const targets = new Set(ids);
  useNotificationStore.setState((state) => {
    let reverted = 0;
    const items = state.items.map((entry) => {
      if (!targets.has(entry.id) || entry.read_at !== stamp) return entry;
      reverted += 1;
      return { ...entry, read_at: null };
    });
    return reverted === 0 ? {} : { items, unreadCount: state.unreadCount + reverted };
  });
}

async function attempt(ids: string[]): Promise<boolean> {
  const stamp = new Date().toISOString();
  applyOptimistic(ids, stamp);
  const ok = await useNotificationStore
    .getState()
    .markRead(ids, { silent: true })
    .catch(() => false);
  if (!ok) rollback(ids, stamp);
  return ok;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 后台静默重试；等待期间被快照标成已读（别的端 / 全部已读）的不再发。 */
async function retryInBackground(ids: string[]): Promise<void> {
  let pending = ids;
  for (let round = 0; round < READ_ON_OPEN_RETRY_LIMIT; round += 1) {
    await wait(READ_ON_OPEN_RETRY_DELAY_MS);
    pending = unreadIds(pending);
    if (pending.length === 0 || (await attempt(pending))) return;
  }
}

function startBatch(ids: string[]): Promise<boolean> {
  const first = attempt(ids);
  for (const id of ids) inFlight.set(id, first);
  void first
    .then((ok) => (ok ? undefined : retryInBackground(ids)))
    .finally(() => {
      for (const id of ids) if (inFlight.get(id) === first) inFlight.delete(id);
    });
  return first;
}

/** 把打开的通知标为已读；没有需要发的 id 时直接返回 true。不抛错。 */
export async function readOnOpen(ids: readonly string[]): Promise<boolean> {
  const requested = [...new Set(ids.filter((id) => id.length > 0))];
  const waiting = requested.flatMap((id) => {
    const pending = inFlight.get(id);
    return pending ? [pending] : [];
  });
  const fresh = unreadIds(requested.filter((id) => !inFlight.has(id)));
  if (fresh.length > 0) waiting.push(startBatch(fresh));
  const results = await Promise.all(waiting);
  return results.every(Boolean);
}

/** 测试用：清空飞行中记录。 */
export function resetReadOnOpenForTest(): void {
  inFlight.clear();
}
