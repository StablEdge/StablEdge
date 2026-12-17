/**
 * 主从对话归属的宿主 IPC 收敛点：契约类型 + 命令调用 + 变更事件订阅。
 * 其他文件只依赖这里导出的类型和函数。
 *
 * 命令名登记在 `platform/commands.ts` 的 `CMD`，入参 / 返回值契约见 `platform/threadLinkCommands.ts`；
 * 事件名与 payload 登记在 `platform/events.ts`。类型来自 Rust codegen（字段 snake_case）。
 * 写命令（set / remove / remove_all / promote / reorder）都带账号作用域 token，list 不带。
 */
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { invokeCmd } from "../../../platform/invoke";
import { listenHostEvent, type UnlistenFn } from "../../../platform/listen";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import type { ThreadLinkChangedPayload, ThreadLinkGroup } from "../../../generated/commands";

export type {
  ThreadLinkChangedPayload,
  ThreadLinkGroup,
  ThreadLinkSlave,
} from "../../../generated/commands";

export function listThreadLinks(): Promise<ThreadLinkGroup[]> {
  return invokeCmd(CMD.THREAD_LINK_LIST);
}

export function setThreadLink(
  slaveThreadId: string,
  masterThreadId: string,
): Promise<ThreadLinkGroup> {
  return invokeCmd(CMD.THREAD_LINK_SET, {
    slaveThreadId,
    masterThreadId,
    scopeToken: requireAccountScopeToken(),
  });
}

export function removeThreadLink(slaveThreadId: string): Promise<void> {
  return invokeCmd(CMD.THREAD_LINK_REMOVE, {
    slaveThreadId,
    scopeToken: requireAccountScopeToken(),
  });
}

export function removeAllThreadLinks(masterThreadId: string): Promise<void> {
  return invokeCmd(CMD.THREAD_LINK_REMOVE_ALL, {
    masterThreadId,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 把从对话改设为主对话：原主对话和其余从对话都挂到它下面。 */
export function promoteThreadLink(slaveThreadId: string): Promise<ThreadLinkGroup> {
  return invokeCmd(CMD.THREAD_LINK_PROMOTE, {
    slaveThreadId,
    scopeToken: requireAccountScopeToken(),
  });
}

export function reorderThreadLinks(
  masterThreadId: string,
  slaveThreadIds: readonly string[],
): Promise<ThreadLinkGroup> {
  return invokeCmd(CMD.THREAD_LINK_REORDER, {
    masterThreadId,
    slaveThreadIds: [...slaveThreadIds],
    scopeToken: requireAccountScopeToken(),
  });
}

/** 订阅宿主的主从关系变更（`thread_link_changed`，全窗口广播）。 */
export function listenThreadLinkChanged(
  handler: (payload: ThreadLinkChangedPayload) => void,
): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.THREAD_LINK_CHANGED, (event) => {
    handler(event.payload);
  });
}
