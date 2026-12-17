import { ChatWorkspaceToolbar } from "./ChatWorkspaceToolbar";
import { ChatWorkspaceLayoutView } from "./ChatWorkspaceLayoutView";
import { PluginWorkspaceMountLayer } from "../plugin-workspace/PluginWorkspaceMountLayer";
import { PluginEditorKeepAliveLayer } from "../plugin-editors/PluginEditorKeepAliveLayer";
import type { ChatPaneLayout } from "./useChatPaneLayout";
import { useBrowserAgentActingEvents } from "../browser-agent/useBrowserAgentActingEvents";

/**
 * 对话工作区外壳：插件专用顶部栏 + 下方按布局树排布的工作区。
 *
 * 插件面板由 {@link PluginWorkspaceMountLayer} 在外壳层稳定饲养，布局树只提供占位槽——
 * 否则隐藏栏、拖块、切预设一改拓扑，React 就会把 iframe 卸掉重载。
 * 编辑器里的插件标签同理：{@link PluginEditorKeepAliveLayer} 常驻其 iframe，切走标签只隐藏。
 */
export function ChatWorkspaceShell({
  layout,
  layoutEditMode = false,
}: {
  layout: ChatPaneLayout;
  layoutEditMode?: boolean;
}) {
  // 浏览器指示条事件只在外壳挂一次（各标签、各分屏共用同一个 store）。
  useBrowserAgentActingEvents();
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <PluginWorkspaceMountLayer />
      <PluginEditorKeepAliveLayer />
      <div className="shrink-0 pr-pane-gap">
        <ChatWorkspaceToolbar />
      </div>
      <div className="flex flex-1 overflow-hidden pr-pane-gap">
        <ChatWorkspaceLayoutView layout={layout} editMode={layoutEditMode} />
      </div>
    </div>
  );
}
