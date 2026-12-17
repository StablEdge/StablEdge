/**
 * 严格保存：撤回、改发、出错重试截断历史后，立刻把截断后的整条对话落盘并等写完；失败抛错，
 * 调用方据此恢复界面，不能像常规保存那样只记日志。
 *
 * 与常规保存共用同一条写盘通道（`chatSaveQueue`）和同一套增量写盘（`chatSaveWrite`）：
 * 有基线时只发被撤掉的段 id，写盘成功后同时更新水合门禁的 revision 和增量基线。以前这里绕过增量
 * 直接整段保存，一条上万段的对话要占 `user.db` 写锁数十秒，期间额度账本等写入撞锁失败；而且
 * 绕过后基线与库版本对不上，紧接着重发时的那次保存也只能整段写，又占一次锁。
 *
 * 不依赖 `chatPersistence`：后者在大量测试里被整体 mock。
 */
import type { ChatSegment } from "../entities/chat/types";
import { isCurrentAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import { ERROR_CODE } from "../platform/errorCodes";
import { isThreadHydrated } from "./chatHydrationGate";
import { scopedThreadKey } from "./chatSaveBaseline";
import { runExclusiveSave } from "./chatSaveQueue";
import { buildSavePayload, writeThreadSave } from "./chatSaveWrite";

/** 未完整水合时内存里可能只有尾页，整条写回会截掉库里的历史，必须拒绝。 */
export class StrictSaveNotHydratedError extends Error {
  constructor(threadId: string) {
    super(`strict save refused: thread not fully hydrated thread=${threadId}`);
    this.name = "StrictSaveNotHydratedError";
  }
}

/**
 * 撤掉该对话未触发的防抖 / 节流保存，等在途写盘结束后，把 `segments` 作为该对话的完整正文写一次。
 * 账号已切换时抛 `SCOPE_STALE`。
 */
export async function saveThreadSegmentsStrict(
  threadId: string,
  segments: ChatSegment[],
  token: AccountScopeToken,
): Promise<void> {
  if (!isCurrentAccountScopeToken(token)) throw new Error(ERROR_CODE.SCOPE_STALE);
  if (!isThreadHydrated(threadId)) throw new StrictSaveNotHydratedError(threadId);
  const payload = buildSavePayload(segments);
  await runExclusiveSave(threadId, scopedThreadKey(threadId, token), token, () =>
    writeThreadSave(threadId, payload, token),
  );
  if (!isCurrentAccountScopeToken(token)) throw new Error(ERROR_CODE.SCOPE_STALE);
}
