import { BINDABLE_TAB_KINDS } from "../../stores/editorTabs";
import { useEditorStore } from "../../stores/editorStore";
import type { TabKindPaneBinding } from "../../stores/editorSplitLayout";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { collectPluginLeafIds, type WorkspaceNode } from "../../stores/workspaceLayoutTree";
import { usePluginWorkspaceStore } from "../plugin-workspace/pluginWorkspaceStore";
import { writeChatPaneHiddenFlags, type ChatPaneHiddenFlags } from "./chatPaneVisibility";

/** 一套布局预设除了树以外还要还原的东西。 */
export interface WorkspacePanesSnapshot {
  hidden: ChatPaneHiddenFlags;
}

/**
 * 应用布局树，并按目标表同步标签种类固定（未列出的种类一律解除固定）。
 *
 * `panes` 缺省表示这是只存了布局树的老预设：那时候板块显隐不属于预设的一部分，
 * 沿用用户当前的显隐更符合预期，硬塞一个默认值反而会把人家的设置冲掉。
 */
export function applyWorkspaceLayoutSnapshot(
  root: WorkspaceNode,
  tabKindPane: TabKindPaneBinding = {},
  panes?: WorkspacePanesSnapshot,
): void {
  const droppedPlugins = pluginLeavesMissingFrom(root);

  useWorkspaceLayoutStore.getState().applyLayout(root);

  const paneIds = new Set(useWorkspaceLayoutStore.getState().editorPaneIds);
  const editor = useEditorStore.getState();
  editor.setTabKindPane("terminal", null);
  for (const kind of BINDABLE_TAB_KINDS) {
    const paneId = tabKindPane[kind];
    editor.setTabKindPane(kind, paneId && paneIds.has(paneId) ? paneId : null);
  }

  if (panes) writeChatPaneHiddenFlags(panes.hidden);

  // 树上新出现的插件叶子由 `restoreFromLayout` 订阅补会话；被这套预设换掉的那些
  // 得在这里显式关掉，否则宿主侧实例会一直挂着没人认领。
  const plugins = usePluginWorkspaceStore.getState();
  for (const leafId of droppedPlugins) void plugins.close(leafId);
}

function pluginLeavesMissingFrom(root: WorkspaceNode): string[] {
  const target = new Set(collectPluginLeafIds(root));
  return Object.keys(usePluginWorkspaceStore.getState().sessions).filter(
    (leafId) => !target.has(leafId),
  );
}
