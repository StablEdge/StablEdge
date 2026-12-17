export { PluginWindowShell } from "./PluginWindowShell";
export { PluginWindowList } from "./PluginWindowList";
export { useWorkspacePluginWindowBridge } from "./usePluginWindowBridge";
// Q459 窗口中继：bridge 线 / 账号线在主窗口登记处理器与回推事件用。
export {
  createRelayAccountHandler,
  registerPluginWindowRelayHandler,
  relayAccountChangedToPluginWindows,
  relayRunEventToPluginWindow,
  type PluginWindowRelayContext,
} from "./relay/installPluginWindowRelay";
