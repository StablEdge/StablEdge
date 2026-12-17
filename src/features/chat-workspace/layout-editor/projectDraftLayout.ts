import { visibleLeafFilter } from "../chatPaneLayout";
import { resolveChatPaneVisibility, type ChatPaneHiddenFlags } from "../chatPaneVisibility";
import {
  projectVisibleLayout,
  type WorkspaceNode,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";

/**
 * 按显隐把一棵（草稿或预设的）布局树投影成可见树。
 *
 * 与真实工作区走同一套有效可见性判定（全藏时对话区强制回显），编辑页里看到的就是确定后
 * 工作区真正的样子。
 */
export function projectDraftLayout(
  root: WorkspaceNode,
  hidden: ChatPaneHiddenFlags,
): WorkspaceRenderNode | null {
  const visibility = resolveChatPaneVisibility(hidden);
  return projectVisibleLayout(
    root,
    visibleLeafFilter({
      file: !visibility.file,
      conversation: !visibility.conversation,
      editor: !visibility.editor,
      terminal: !visibility.terminal,
    }),
  );
}
