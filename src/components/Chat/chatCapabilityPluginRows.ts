/**
 * 「能力」选择器插件面板的行模型（从 `ChatSkillPluginPickers` 拆出）：无界面的对话插件、
 * 工作区插件、外置窗口插件三种行，以及决定它进「已启用」还是「可用」列的判定。
 */
import { useOpenPluginWindows } from "../../features/plugin-window/useOpenPluginWindows";
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import type { AvailablePluginWorkspace } from "../../features/plugin-workspace/pluginWorkspaceCatalog";
import { usePluginWorkspaceStore } from "../../features/plugin-workspace/pluginWorkspaceStore";
import { usePluginActivationItems } from "../../features/plugin-workspace/usePluginActivation";
import { pluginLeafId } from "../../stores/workspaceLayoutTree";
import { capabilityWindowRow, type CapabilityWindowRowState } from "./ChatCapabilityWindowRow";

export type PluginRow =
  | { kind: "chat"; item: ReturnType<typeof usePluginActivationItems>[number] }
  | {
      kind: "workspace";
      definition: AvailablePluginWorkspace;
      leafId: ReturnType<typeof pluginLeafId>;
      opened: boolean;
    }
  | CapabilityWindowRowState;

export function isRowEnabled(row: PluginRow): boolean {
  if (row.kind === "chat") return row.item.active;
  if (row.kind === "window") return row.openWindow !== undefined;
  return row.opened;
}

/** 本对话的插件行：对话插件在前，工作区 / 外置窗口插件在后。 */
export function useCapabilityPluginRows(threadKey: string): PluginRow[] {
  const activationItems = usePluginActivationItems(threadKey);
  const anchors = usePluginActivationStore((state) => state.surfaceAnchors);
  const modes = usePluginActivationStore((state) => state.modes);
  const openWindows = useOpenPluginWindows();
  const workspaces = usePluginWorkspaceStore((state) => state.available);
  const sessions = usePluginWorkspaceStore((state) => state.sessions);
  return [
    ...activationItems.map((item): PluginRow => ({ kind: "chat", item })),
    ...workspaces.map((definition): PluginRow => {
      // 窗口是进程级的，不按对话锚点算：主窗口开着就是已启用。
      if (definition.launchWindowId) return capabilityWindowRow(definition, openWindows, modes);
      const leafId = pluginLeafId(definition.pluginId, definition.workspace.id);
      // 别的对话打开的不算本对话已启用；在这里点它会把锚点转到本对话。
      const opened = leafId in sessions && anchors[leafId] === threadKey;
      return { kind: "workspace", definition, leafId, opened };
    }),
  ];
}
