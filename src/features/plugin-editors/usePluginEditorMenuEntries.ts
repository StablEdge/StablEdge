/**
 * 「打开方式」菜单里的插件编辑器组：列出能打开该扩展名的全部候选（不论是否记住、
 * 内置是否支持）。菜单项 id 为 `plugin:<pluginId>/<editorId>`，`openMenuDefaults`
 * 不认识它，所以不会被包装成「设为默认」，也不会被标「默认」。
 */
import { Puzzle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { OpenMenuEntry } from "../../components/Chat/chatCards/openMenuTypes";
import { extOfPath } from "../open-with/openChoices";
import { pluginChoiceOf } from "../open-with/openWithTypes";
import { pluginLabel } from "../plugin-workspace/pluginWorkspaceLabels";
import { openPluginEditor } from "./openPluginEditor";
import { candidatesForExt } from "./pluginEditorCatalog";
import { usePluginEditorCandidateList } from "./pluginEditorStore";

export function usePluginEditorMenuEntries(
  path: string,
  options: { isDirectory?: boolean; remote?: boolean; typeName?: string } = {},
): OpenMenuEntry[] {
  const { t, i18n } = useTranslation("common");
  const all = usePluginEditorCandidateList();
  if (!path || options.isDirectory || options.remote) return [];
  return candidatesForExt(all, extOfPath(options.typeName ?? path)).map((candidate) => ({
    id: pluginChoiceOf(candidate.pluginId, candidate.editorId),
    label: t("pluginEditor.menu.openWith", {
      name: pluginLabel(candidate.definition, i18n.language),
    }),
    icon: Puzzle,
    run: () => openPluginEditor(path, candidate.pluginId, candidate.editorId),
  }));
}
