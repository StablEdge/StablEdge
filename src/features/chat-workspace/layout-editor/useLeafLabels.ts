import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChatPaneLabels } from "../useChatPaneLabels";
import { usePluginWorkspaceStore, workspaceTitle } from "../../plugin-workspace";
import {
  WORKSPACE_PANE_KIND,
  collectLeafIds,
  leafKindOf,
  type WorkspaceLeafId,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";

/**
 * 画布上每块磁贴的标题。
 *
 * 编辑器可能同时有好几个分屏组，光写「编辑器」会分不清哪块是哪块，所以按视觉顺序
 * 编号；只有一个分屏时退回不带编号的原名。插件那一块直接用它自报的标题。
 */
export function useLeafLabels(
  root: WorkspaceRenderNode | null,
): (leafId: WorkspaceLeafId) => string {
  const { t, i18n } = useTranslation("workspace");
  const paneLabels = useChatPaneLabels();
  const pluginSessions = usePluginWorkspaceStore((s) => s.sessions);
  const locale = i18n.language;

  return useMemo(() => {
    const editorLeaves = root
      ? collectLeafIds(root).filter((leafId) => leafKindOf(leafId) === WORKSPACE_PANE_KIND.EDITOR)
      : [];
    return (leafId: WorkspaceLeafId) => {
      const kind = leafKindOf(leafId);
      if (!kind) return leafId;
      if (kind === WORKSPACE_PANE_KIND.PLUGIN) {
        const entry = pluginSessions[leafId];
        if (!entry) return t("pluginWorkspace.button");
        return workspaceTitle(entry.definition, locale, entry.titleOverride);
      }
      if (kind !== WORKSPACE_PANE_KIND.EDITOR || editorLeaves.length <= 1) {
        return paneLabels[kind];
      }
      const index = editorLeaves.indexOf(leafId);
      return t("layoutEdit.editorSplitLabel", {
        label: paneLabels[kind],
        index: index >= 0 ? index + 1 : editorLeaves.length,
      });
    };
  }, [root, paneLabels, pluginSessions, locale, t]);
}
