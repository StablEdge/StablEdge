import { requestChatPage } from "../../stores/chatPageRequestStore";
import { openPluginEntry } from "../plugin-window/pluginEntryLaunch";
import { sendThreadKey } from "../plugin-workspace/agentBindings";
import { PLUGIN_SURFACE_REF_KIND } from "./constants";
import type { PluginProfileMenuEntry } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

/**
 * 按 `PluginSurfaceRef` 打开信息条菜单项的目标。目标在目录阶段已核对属于同一插件，
 * 且开窗类菜单项已被过滤掉（窗口统一从「能力」里打开），这里只负责路由：
 * workspace → 回到对话页并打开侧栏面板；page → 切到插件整页。
 *
 * workspace 仍经 `openPluginEntry`：目录过滤以列表刷新时的 manifest 为准，万一点击时
 * 主窗口判定已变，由它兜底按开窗处理，而不是错开一个空面板。
 */
export async function openProfileMenuEntry(entry: PluginProfileMenuEntry): Promise<void> {
  switch (entry.kind) {
    case PLUGIN_SURFACE_REF_KIND.WORKSPACE:
      await openPluginEntry({
        definition: entry.workspace,
        threadKey: sendThreadKey(null),
        beforePanel: () => requestChatPage(false),
      });
      return;
    case PLUGIN_SURFACE_REF_KIND.PAGE:
      usePluginSurfaceCatalogStore.getState().openPage(entry.pageKey);
      return;
  }
}
