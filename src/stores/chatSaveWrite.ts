/**
 * 一次写盘：优先增量（THREAD_MESSAGES_PATCH），不能增量时完整保存（THREAD_MESSAGES_SAVE）。
 *
 * 增量与上次确认落盘（或完整水合读出）的段比较，只发变化段和被删的段 id，基线见
 * `chatSaveBaseline`。基线绑定在对应的 revision 上；revision 对不上、段缺 id 或 id 重复、变化过多
 * 时直接完整保存。增量被宿主拒绝（旧格式等）或报其他错误时退回完整保存。
 *
 * 撞锁（`THREAD_MESSAGES_BUSY`）例外：退避重发增量仍拿不到锁时不退回完整保存，保留基线把错误
 * 抛给调用方，稍后仍按增量重发。宿主撞锁时事务已回滚、库内容与基线仍一致；而完整保存一条大
 * 对话要占写锁数十秒，锁越忙越改发完整保存只会让拥堵更重。
 *
 * 常规保存（`chatPersistence`）与严格保存（`chatSaveStrict`）都走这里，写盘成功后同时更新水合
 * 门禁的 revision 和增量基线，二者始终对得上，下一次保存才能继续走增量。
 */
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import type { ChatSegment } from "../entities/chat/types";
import { sortSegments } from "./renderTurns";
import { invokePatchWithBusyRetry, isThreadBusyError } from "./chatPatchRetry";
import {
  diffAgainst,
  forgetSavedBaseline,
  rememberSavedBaseline,
  savedBaselineFor,
  scopedThreadKey,
  serializeSegments,
  type PatchDelta,
  type SavePayload,
} from "./chatSaveBaseline";
import { getThreadHydratedRevision, updateThreadHydratedRevision } from "./chatHydrationGate";
import { isCurrentAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";

/**
 * 落盘快照只排序、取 id，不序列化：只有增量的变化段和完整保存才在写盘时序列化。
 * 导出供 `chatPerf.perf.ts` 测量落盘快照的主线程耗时。
 */
export function buildSavePayload(segments: ChatSegment[]): SavePayload {
  const sorted = sortSegments(segments);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const segment of sorted) {
    const id = typeof segment.id === "string" ? segment.id : "";
    if (!id || seen.has(id)) return { segments: sorted, ids: null };
    seen.add(id);
    ids.push(id);
  }
  return { segments: sorted, ids };
}

function acceptSaved(
  threadId: string,
  scopedKey: string,
  payload: SavePayload,
  revision: unknown,
): void {
  if (typeof revision !== "number" || !Number.isFinite(revision)) {
    forgetSavedBaseline(scopedKey);
    return;
  }
  updateThreadHydratedRevision(threadId, revision);
  rememberSavedBaseline(scopedKey, threadId, payload, revision);
}

/** 增量写盘；返回 false 表示需要完整保存。撞锁用尽时保留基线并抛出。 */
async function sendPatch(
  threadId: string,
  scopedKey: string,
  payload: SavePayload,
  delta: PatchDelta,
  expectedRevision: number,
  token: AccountScopeToken,
): Promise<boolean> {
  let revision: number;
  try {
    revision = await invokePatchWithBusyRetry(threadId, delta, expectedRevision, token);
  } catch (e) {
    if (isThreadBusyError(e)) {
      logger.warn(`[chat-persistence] patch save still locked; keep baseline thread=${threadId}`);
      throw e;
    }
    forgetSavedBaseline(scopedKey);
    logger.warn(`[chat-persistence] patch save fell back to full save thread=${threadId}`, e);
    return false;
  }
  if (isCurrentAccountScopeToken(token)) acceptSaved(threadId, scopedKey, payload, revision);
  return true;
}

/** 写一次盘；失败抛错，账号已切换时静默放弃（新账号不该收到旧账号的写入）。 */
export async function writeThreadSave(
  threadId: string,
  payload: SavePayload,
  token: AccountScopeToken,
): Promise<void> {
  if (!isCurrentAccountScopeToken(token)) return;
  const scopedKey = scopedThreadKey(threadId, token);
  const expectedRevision = getThreadHydratedRevision(threadId) ?? null;
  const baseline = savedBaselineFor(scopedKey);
  const delta =
    expectedRevision !== null && baseline?.revision === expectedRevision
      ? diffAgainst(payload, baseline)
      : null;
  if (delta && expectedRevision !== null) {
    if (delta.upserts.length === 0 && delta.removedIds.length === 0) return;
    if (await sendPatch(threadId, scopedKey, payload, delta, expectedRevision, token)) return;
    if (!isCurrentAccountScopeToken(token)) return;
  }
  forgetSavedBaseline(scopedKey);
  const revision = await invokeCmd(CMD.THREAD_MESSAGES_SAVE, {
    threadId,
    data: serializeSegments(payload.segments),
    expectedRevision,
    scopeToken: token,
  });
  if (!isCurrentAccountScopeToken(token)) return;
  acceptSaved(threadId, scopedKey, payload, revision);
}
