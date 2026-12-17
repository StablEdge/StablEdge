import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { bridgeError, requiredString } from "../bridgeMessaging";
import { PLUGIN_SURFACE_KIND } from "./pluginSurfaceConstants";
import type {
  PluginSurfaceMethodRouter,
  PluginSurfaceRequest,
  PluginSurfaceRequestHandler,
} from "./pluginSurfaceTypes";
import { isPluginSurfaceRoutedMethod } from "./surfaceMethodRouter";

export interface PluginSurfaceDispatchOptions {
  handler: PluginSurfaceRequestHandler;
  router: PluginSurfaceMethodRouter;
  /** 插件经 `ui.report_crash` 报告崩溃；返回值不影响插件收到的应答。 */
  onCrash?: (message: string) => void;
}

/**
 * 一次已放行请求的派发顺序（与位置无关）：
 *
 * 1. `window.*` / `profile.set_status` → 注入的 method router（默认拒绝）；
 * 2. `ui.report_crash` → 宿主统一记录并通知调用方（崩溃占位由宿主决定是否显示）；
 * 3. `starter_view.apply` 只有示例卡查看浮层能调，其余位置在这里统一拒绝（各 handler 另有显式拒绝）；
 * 4. 其余 → 位置专属 handler；`bridge.ready` 的结果附上打开方给的 `initial_context`。
 */
export async function dispatchPluginSurfaceRequest(
  request: PluginSurfaceRequest,
  { handler, router, onCrash }: PluginSurfaceDispatchOptions,
): Promise<unknown> {
  const { envelope, context } = request;
  if (isPluginSurfaceRoutedMethod(envelope.method)) return router(request);
  if (envelope.method === PLUGIN_WORKSPACE_METHOD.UI_REPORT_CRASH) {
    const message = requiredString(envelope.params.message, "message");
    console.error("[plugin-surface] plugin runtime crashed", context.surfaceKind, message);
    onCrash?.(message);
    return { reported: true };
  }
  if (
    envelope.method === PLUGIN_WORKSPACE_METHOD.STARTER_VIEW_APPLY &&
    context.surfaceKind !== PLUGIN_SURFACE_KIND.STARTER_VIEW
  ) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      "starter_view.apply is only available in a starter card view",
    );
  }
  const result = await handler(request);
  if (
    envelope.method === PLUGIN_WORKSPACE_METHOD.BRIDGE_READY &&
    context.initialContext &&
    result &&
    typeof result === "object"
  ) {
    return { ...result, initial_context: context.initialContext };
  }
  return result;
}
