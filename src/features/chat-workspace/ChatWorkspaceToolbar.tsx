import { PluginWorkspaceTopbar } from "../plugin-topbar/PluginTopbarSlot";

/**
 * 插件专用工作区顶部栏。宿主不在这里放置工作区名、搜索或其它内置操作，
 * 保留整行给插件贡献，最多形成左、中、右三个分区；full 贡献可独占整行。
 */
export function ChatWorkspaceToolbar() {
  return <PluginWorkspaceTopbar onActivateChat={() => {}} />;
}
