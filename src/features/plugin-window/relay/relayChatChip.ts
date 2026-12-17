/**
 * 插件窗口壳页里的 `chat.insert_chip`（0.4.6 插件包裹）。
 *
 * 输入框只在主窗口，独立窗口、悬浮窗是另一个 webview。这里在本窗口的 surface router 上登记一个
 * 处理器，把请求经窗口中继交给主窗口；主窗口端的处理器（核 `chat_chips[]` 声明、按栏落点、插入）
 * 由 `plugin-workspace` 登记到中继。`user_activated` 取壳页入口按浏览器激活状态改写后的值，
 * 宿主 `relay_policy::admit_method` 没有手势就拒绝；身份不从这里传，宿主按调用方窗口会话填。
 */
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { registerPluginSurfaceMethodHandler } from "../../plugin-workspace/surface";
import { relayPluginWindowMethod, type PluginWindowRelayShellDeps } from "./relayShellClient";

/** `instanceId` 是本窗口的插件实例（宿主据此核对调用方窗口会话）。返回注销函数。 */
export function installShellChatChipRelay(
  instanceId: string,
  deps?: PluginWindowRelayShellDeps,
): () => void {
  return registerPluginSurfaceMethodHandler(
    PLUGIN_WORKSPACE_METHOD.CHAT_INSERT_CHIP,
    ({ envelope }) => relayPluginWindowMethod(instanceId, envelope.method, envelope.params, deps),
  );
}
