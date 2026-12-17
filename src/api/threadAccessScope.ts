/**
 * 对话级文件访问范围的宿主命令（docs/events.md §2.61）。宿主是唯一状态来源，前端只调这些命令，
 * 并按事件 `thread_access_scope_changed` 更新镜像。全局值不走这里：它是用户配置的 `accessScope`，
 * 由 `configStore.updateScope` 改。
 */
import type {
  ThreadAccessScopeSnapshot,
  ThreadAccessScopeStateView,
  ThreadAccessScopeValue,
} from "../generated/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

/** 设的值与全局相同即回到跟随全局。 */
export const setThreadAccessScope = (
  threadId: string,
  scope: ThreadAccessScopeValue,
): Promise<ThreadAccessScopeStateView> =>
  invokeCmd(CMD.THREAD_ACCESS_SCOPE_SET, {
    threadId,
    scope,
    scopeToken: requireAccountScopeToken(),
  });

export const getThreadAccessScopeSnapshot = (): Promise<ThreadAccessScopeSnapshot> =>
  invokeCmd(CMD.THREAD_ACCESS_SCOPE_SNAPSHOT, { scopeToken: requireAccountScopeToken() });

/** 分叉：新对话照抄来源对话的覆盖。 */
export const inheritThreadAccessScope = (
  sourceId: string,
  targetId: string,
): Promise<ThreadAccessScopeStateView> =>
  invokeCmd(CMD.THREAD_ACCESS_SCOPE_INHERIT, {
    sourceId,
    targetId,
    scopeToken: requireAccountScopeToken(),
  });
