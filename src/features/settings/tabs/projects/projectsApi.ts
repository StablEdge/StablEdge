/**
 * 设置 › 已归档对话的「彻底删除」命令（契约见 `.scratch-review/0.4.7-archive-mw/接口-A数据层.md`，
 * 前端登记在 `platform/archiveCommands.ts`）。归档 / 恢复不在这里，复用侧栏的
 * `features/workspace-archive/archiveActions`。
 *
 * 命令成功后宿主向所有窗口广播 `thread_archive_changed`（purged），由
 * `features/archive-sync/useArchiveEventsSync` 统一改 store；设置页只读 store。
 */
import { CMD } from "../../../../platform/commands";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../../../platform/invoke";
import { requireAccountScopeToken } from "../../../../platform/accountScope";

/** 彻底删除一条已归档对话；删除范围与普通删除对话一致（宿主共用实现）。 */
export async function purgeArchivedThread(id: string): Promise<void> {
  await invokeCmd(CMD.THREAD_PURGE, { id, scopeToken: requireAccountScopeToken() });
}

/** 宿主以「有对话在跑」拒绝时，返回那些对话的 id；别的错误返回 null。 */
export function runningThreadIdsOf(error: unknown): string[] | null {
  if (!CommandError.is(error) || error.code !== ERROR_CODE.ARCHIVE_THREAD_RUNNING) return null;
  const details: unknown = error.details;
  if (!details || typeof details !== "object") return [];
  const ids = (details as Record<string, unknown>).runningThreadIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** 失败提示里用的原因文本。 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
