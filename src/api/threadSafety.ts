/**
 * 对话安全档宿主命令（docs/mode/手机安全档契约.md §7.10）。宿主是唯一状态来源，
 * 前端只调这些命令，并按事件 `thread_safety_changed` 更新镜像。
 */
import type {
  ThreadSafetyImportEntry,
  ThreadSafetyLevel,
  ThreadSafetySnapshot,
  ThreadSafetyStateView,
} from "../generated/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

export const setThreadSafety = (
  threadId: string,
  level: ThreadSafetyLevel,
): Promise<ThreadSafetyStateView> =>
  invokeCmd(CMD.THREAD_SAFETY_SET, { threadId, level, scopeToken: requireAccountScopeToken() });

export const getThreadSafetySnapshot = (): Promise<ThreadSafetySnapshot> =>
  invokeCmd(CMD.THREAD_SAFETY_SNAPSHOT, { scopeToken: requireAccountScopeToken() });

export const inheritThreadSafety = (
  sourceId: string,
  targetId: string,
): Promise<ThreadSafetyStateView> =>
  invokeCmd(CMD.THREAD_SAFETY_INHERIT, {
    sourceId,
    targetId,
    scopeToken: requireAccountScopeToken(),
  });

/** 全局默认的唯一写入入口：设置页与菜单底部开关都调它（§7.11）。 */
export const setGlobalSafety = (enabled: boolean): Promise<ThreadSafetyStateView> =>
  invokeCmd(CMD.THREAD_SAFETY_GLOBAL_SET, { enabled, scopeToken: requireAccountScopeToken() });

export const importThreadSafety = async (entries: ThreadSafetyImportEntry[]): Promise<number> =>
  (await invokeCmd(CMD.THREAD_SAFETY_IMPORT, { entries, scopeToken: requireAccountScopeToken() }))
    .imported;

/** 桌面对话的插件登记（§7.8.1），由持有该对话焦点的窗口上报。 */
export const syncThreadPlugins = (threadKey: string, pluginIds: string[]): Promise<void> =>
  invokeCmd(CMD.PLUGIN_THREAD_ACTIVATION_SYNC, {
    threadKey,
    pluginIds,
    scopeToken: requireAccountScopeToken(),
  });
