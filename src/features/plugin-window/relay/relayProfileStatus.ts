/**
 * 插件窗口壳页里的 `profile.set_status`（插件平台 #3）。
 *
 * 信息条渲染在主窗口，独立窗口、悬浮窗是另一个 webview，本地没有信息条状态。这里在本窗口的
 * surface router 上登记一个处理器，把请求经窗口中继交给主窗口；主窗口端由
 * `plugin-pages/profileStatus.ts` 的 `installProfileStatusHandler` 登记，按宿主填写的
 * `plugin_id` 核对清单 `profile_items[]` 并共用同一份限流。身份不从这里传，宿主按调用方窗口会话填。
 */
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { registerPluginSurfaceMethodHandler } from "../../plugin-workspace/surface";
import { relayPluginWindowMethod, type PluginWindowRelayShellDeps } from "./relayShellClient";

/** `instanceId` 是本窗口的插件实例（宿主据此核对调用方窗口会话）。返回注销函数。 */
export function installShellProfileStatusRelay(
  instanceId: string,
  deps?: PluginWindowRelayShellDeps,
): () => void {
  return registerPluginSurfaceMethodHandler(
    PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
    ({ envelope }) => relayPluginWindowMethod(instanceId, envelope.method, envelope.params, deps),
  );
}
