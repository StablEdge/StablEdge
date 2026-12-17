import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useEditorStore } from "../../stores/editorStore";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { EDITOR_MAX_PANES } from "./constants";
import { EditorPane } from "./EditorPane";

/**
 * 编辑器分屏组在工作区布局树中所占的一个槽位。
 *
 * 每个分屏组都是布局树上一个独立的叶子，可以被摆到工作区的任意位置（比如把终端分屏
 * 摆到文件树下方）。本组件填满所在槽位，只负责挑出该分屏名下的标签交给 `EditorPane`。
 */
export function EditorPaneSlot({
  paneId,
  borrowedTabId = null,
}: {
  paneId: string;
  /** 见 `EditorPane` 同名参数。 */
  borrowedTabId?: string | null;
}) {
  const pane = useEditorStore((s) => s.panes.find((candidate) => candidate.id === paneId));
  const ownedTabs = useEditorStore(
    useShallow((s) => s.tabs.filter((tab) => s.tabPaneId[tab.id] === paneId)),
  );
  const isActive = useEditorStore((s) => s.activePaneId === paneId);
  const paneCount = useWorkspaceLayoutStore((s) => s.editorPaneIds.length);

  if (!pane) return null;

  return (
    <EditorPane
      pane={pane}
      ownedTabs={ownedTabs}
      isActive={isActive}
      canSplit={paneCount < EDITOR_MAX_PANES}
      canClose={paneCount > 1}
      borrowedTabId={borrowedTabId}
    />
  );
}

/**
 * 编辑工作区整体的常驻副作用（与具体分屏无关，只在编辑工作区可见时挂一次）。
 *
 * 编辑器可见时为空态自动打开主页。终端会话同步已迁至独立终端工作区。
 */
export function EditorWorkspaceEffects() {
  const openHome = useEditorStore((s) => s.openHome);
  const hasContent = useEditorStore((s) => s.tabs.length > 0);

  useEffect(() => {
    if (!hasContent) openHome();
  }, [hasContent, openHome]);
  return null;
}
