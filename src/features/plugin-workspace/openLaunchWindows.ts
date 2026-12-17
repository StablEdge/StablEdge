import type { PluginWindowInfo } from "../../platform/pluginWindows";
import { pluginLeafId, type WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { findOpenWindow } from "../plugin-window/useOpenPluginWindows";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceCatalog";

/** 「已打开」里的一个 launch=window 窗口：插件定义 + 宿主窗口列表里的那一项。 */
export interface OpenLaunchWindow {
  leafId: WorkspaceLeafId;
  definition: AvailablePluginWorkspace;
  window: PluginWindowInfo;
}

/** 可用插件里声明了 launch=window、且窗口正开着的那些。 */
export function openLaunchWindows(
  available: AvailablePluginWorkspace[],
  windows: PluginWindowInfo[],
): OpenLaunchWindow[] {
  return available.flatMap((definition) => {
    const window = findOpenWindow(windows, definition.pluginId, definition.launchWindowId);
    return window
      ? [{ leafId: pluginLeafId(definition.pluginId, definition.workspace.id), definition, window }]
      : [];
  });
}
