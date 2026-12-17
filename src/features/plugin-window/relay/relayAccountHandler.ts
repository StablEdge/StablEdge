/**
 * 窗口经中继调 `account.*` 时主窗口这一端的处理器（Q459 契约 §3.7–3.9、第 10 节第 24 条）。
 *
 * 窗口实例不在主窗口的 surface 登记表里，账号线的 `isAccountAccessAllowed` 查不到它；这里只认
 * 宿主按窗口会话核出的 `context.granted`。方法 → 权限与投影函数由账号线导出
 * （`ACCOUNT_METHOD_PERMISSION`、`projectAccount*`、`readAccountQuotaSource`），经 deps 注入，
 * 本文件不另写一套判定和投影。不读请求参数，也不触发额度刷新。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import type { PluginWindowRelayHandler } from "./relayHandlers";

/** 拒绝 `account.*` 时给插件的说法；账号线（plugin-account/constants）从这里转出，不另写一份。 */
export const ACCOUNT_DENIED_MESSAGE = "account permission is not granted for this surface";

export interface RelayAccountHandlerDeps<Source> {
  /** 方法 → 放行所需的权限（账号线 `ACCOUNT_METHOD_PERMISSION`）。 */
  permissionOf: Readonly<Record<string, string>>;
  /** 方法 → 投影（账号线 `projectAccountBalance` / `projectAccountUsageByModel` / `projectAccountUsage`）。 */
  projectors: Readonly<Record<string, (source: Source) => unknown>>;
  /** 读主窗口当前的额度状态（账号线 `readAccountQuotaSource`）。 */
  readSource: () => Source;
}

export function createRelayAccountHandler<Source>(
  deps: RelayAccountHandlerDeps<Source>,
): PluginWindowRelayHandler {
  return async (method, _params, context) => {
    const permission = Object.hasOwn(deps.permissionOf, method)
      ? deps.permissionOf[method]
      : undefined;
    const project = Object.hasOwn(deps.projectors, method) ? deps.projectors[method] : undefined;
    if (!permission || !project || !context.granted.includes(permission)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        ACCOUNT_DENIED_MESSAGE,
      );
    }
    return project(deps.readSource());
  };
}
