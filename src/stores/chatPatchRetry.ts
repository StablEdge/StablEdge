/**
 * 增量写盘（THREAD_MESSAGES_PATCH）撞锁时的退避重试。
 *
 * 大对话整段保存会长时间持有 `user.db` 写锁。增量保存撞锁后若立刻退回整段保存，锁越忙
 * 整段保存越多、占锁越久，形成正反馈。宿主撞锁用尽自身重试后返回 `THREAD_MESSAGES_BUSY`
 * （事务已回滚、revision 没动），前端保留基线、按常量退避后重发同一份增量；超过上限把错误交回
 * 调用方，调用方仍保留基线、不退回整段保存（见 `chatSaveWrite`）。判断只看错误码，不匹配错误文案。
 */
import { isCurrentAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { THREAD_ERROR } from "../platform/threadErrorCodes";
import type { PatchDelta } from "./chatSaveBaseline";

/** 撞锁后重发增量的最多次数（不含首次）。 */
export const PATCH_BUSY_MAX_RETRIES = 3;
/** 第一次重发前的退避（ms）。 */
export const PATCH_BUSY_BASE_DELAY_MS = 1000;
/** 每次重发后退避的放大倍数。 */
const PATCH_BUSY_BACKOFF_FACTOR = 2;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 宿主是否报了 `user.db` 写锁争用（`SerializableError.code`）。 */
export function isThreadBusyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === THREAD_ERROR.THREAD_MESSAGES_BUSY
  );
}

/**
 * 执行 `attempt`；撞锁时退避重做，最多 {@link PATCH_BUSY_MAX_RETRIES} 次。其他错误、超过
 * 上限，或 `shouldContinue()` 为 false（如账号已切换）时抛出最后一次的错误。
 */
export async function withPatchBusyRetry<T>(
  attempt: () => Promise<T>,
  shouldContinue: () => boolean,
): Promise<T> {
  for (let retry = 0; ; retry += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!isThreadBusyError(error) || retry >= PATCH_BUSY_MAX_RETRIES || !shouldContinue()) {
        throw error;
      }
      const wait = PATCH_BUSY_BASE_DELAY_MS * PATCH_BUSY_BACKOFF_FACTOR ** retry;
      logger.warn(`[chat-persistence] patch save hit database lock; retry in ${wait}ms`);
      await delay(wait);
      if (!shouldContinue()) throw error;
    }
  }
}

/**
 * 发一次增量写盘（THREAD_MESSAGES_PATCH），撞锁时按 {@link withPatchBusyRetry} 退避重发同一份
 * 增量；账号切换后不再重发。返回宿主确认的新 revision。
 */
export function invokePatchWithBusyRetry(
  threadId: string,
  delta: PatchDelta,
  expectedRevision: number,
  token: AccountScopeToken,
): Promise<number> {
  const upsertsJson = `[${delta.upserts.join(",")}]`;
  return withPatchBusyRetry(
    () =>
      invokeCmd(CMD.THREAD_MESSAGES_PATCH, {
        threadId,
        upsertsJson,
        removedIds: delta.removedIds,
        expectedRevision,
        scopeToken: token,
      }),
    () => isCurrentAccountScopeToken(token),
  );
}
