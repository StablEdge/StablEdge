/**
 * 按 `PluginSurfaceRef` 打开插件的一个位置（工作区 / 整页 / 窗口）。
 *
 * 示例卡 invoke 回执里的 `opens`（example-prompts/pluginCardActions）与插件包裹按声明的
 * `open` 双击打开（chat/plugin-chip/pluginChipFacts）共用。原先放在示例卡里，包裹为了打开
 * 只好反向引示例卡、再经示例卡的「引入」绕回包裹接口，形成环；下沉到插件位置这一层后两边都只往下引。
 */
import type { PluginSurfaceRef } from "../../generated/commands";
import { openPluginWindow } from "../../platform/pluginWindows";
import { requestChatPage } from "../../stores/chatPageRequestStore";
import { openPluginEntry } from "../plugin-window/pluginEntryLaunch";
import { sendThreadKey } from "../plugin-workspace/agentBindings";
import { usePluginWorkspaceStore } from "../plugin-workspace/pluginWorkspaceStore";
import { PLUGIN_SURFACE_REF_KIND } from "./constants";
import { pluginContributionKey } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

/** 打开 `opens` 指向的位置；位置已不可用（停用、权限收回）时返回 false。 */
export async function openPluginSurface(
  pluginId: string,
  opens: PluginSurfaceRef,
  threadId: string | null,
): Promise<boolean> {
  switch (opens.kind) {
    case PLUGIN_SURFACE_REF_KIND.WORKSPACE: {
      const definition = usePluginWorkspaceStore
        .getState()
        .available.find((item) => item.pluginId === pluginId && item.workspace.id === opens.id);
      if (!definition) return false;
      // 开窗失败由 openPluginEntry 自己提示，这里不再提示一遍。
      await openPluginEntry({
        definition,
        threadKey: sendThreadKey(threadId),
        beforePanel: () => requestChatPage(false),
      });
      return true;
    }
    case PLUGIN_SURFACE_REF_KIND.PAGE: {
      const catalog = usePluginSurfaceCatalogStore.getState();
      const key = pluginContributionKey(pluginId, opens.id);
      if (!catalog.catalog.pages.some((page) => page.key === key)) return false;
      catalog.openPage(key);
      return true;
    }
    case PLUGIN_SURFACE_REF_KIND.WINDOW:
      await openPluginWindow({ plugin_id: pluginId, window_id: opens.id, user_activated: true });
      return true;
    default:
      return false;
  }
}
