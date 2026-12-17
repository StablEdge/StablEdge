/**
 * 插件编辑器候选（纯函数）：已启用、编辑器挂载的 workspace 已授权 `ui.workspace` 的
 * `contributions.editors`，按扩展名展开。授权口径与侧栏 workspace 完全一致
 * （复用 `mapAvailablePluginWorkspaces`），不从 optional 声明推断授权。
 */
import type {
  PluginEditorContribution,
  PluginEditorMode,
  PluginEditorPriority,
  PluginRecord,
} from "../../generated/commands";
import {
  mapAvailablePluginWorkspaces,
  type AvailablePluginWorkspace,
} from "../plugin-workspace/pluginWorkspaceCatalog";
import { isPreferredPluginEditor } from "../open-with/openWithTypes";
import { PLUGIN_EDITOR_REQUIRED_CAPABILITY } from "./pluginEditorConstants";

export interface PluginEditorCandidate {
  pluginId: string;
  editorId: string;
  /** manifest 里的编辑器标题。 */
  title: string;
  extensions: readonly string[];
  mode: PluginEditorMode;
  /** `default`：该扩展名的默认打开方式候选；`option`：只进「打开方式」菜单。 */
  priority: PluginEditorPriority;
  /** 编辑器挂载的 workspace（含已授权能力、展示名、i18n）。 */
  definition: AvailablePluginWorkspace;
}

type ManifestWithEditors = PluginRecord["manifest"] & {
  contributions?: { editors?: PluginEditorContribution[] } | null;
};

export function mapPluginEditorCandidates(
  records: readonly PluginRecord[],
): PluginEditorCandidate[] {
  const workspaces = mapAvailablePluginWorkspaces([...records]);
  return records.flatMap((record) => {
    const editors = (record.manifest as ManifestWithEditors).contributions?.editors ?? [];
    return editors.flatMap((editor): PluginEditorCandidate[] => {
      const definition = workspaces.find(
        (item) => item.pluginId === record.plugin_id && item.workspace.id === editor.workspace,
      );
      if (!definition || !definition.capabilities.includes(PLUGIN_EDITOR_REQUIRED_CAPABILITY)) {
        return [];
      }
      return [
        {
          pluginId: record.plugin_id,
          editorId: editor.id,
          title: editor.title,
          extensions: editor.extensions,
          mode: editor.mode,
          priority: editor.priority,
          definition,
        },
      ];
    });
  });
}

/**
 * 能打开该扩展名的候选（扩展名小写、不含点）。`priority: "default"` 的排在前面，
 * 同一档内保持原顺序（插件列表顺序、清单里的声明顺序）。
 */
export function candidatesForExt(
  candidates: readonly PluginEditorCandidate[],
  ext: string,
): PluginEditorCandidate[] {
  if (!ext) return [];
  const matched = candidates.filter((candidate) => candidate.extensions.includes(ext));
  return [
    ...matched.filter(isPreferredPluginEditor),
    ...matched.filter((candidate) => !isPreferredPluginEditor(candidate)),
  ];
}

/** 「用插件打开？」提示框里列的候选：只有默认打开方式候选（`priority: "default"`）。 */
export function promptCandidatesForExt(
  candidates: readonly PluginEditorCandidate[],
  ext: string,
): PluginEditorCandidate[] {
  return candidatesForExt(candidates, ext).filter(isPreferredPluginEditor);
}

export function findCandidate(
  candidates: readonly PluginEditorCandidate[],
  pluginId: string,
  editorId: string,
): PluginEditorCandidate | undefined {
  return candidates.find(
    (candidate) => candidate.pluginId === pluginId && candidate.editorId === editorId,
  );
}
