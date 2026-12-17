/**
 * 启动恢复后的插件标签重新解析（方案 §3.4，重启策略 (a)；插件不可用时即为 (b)）。
 *
 * 会话快照只存路径，不存插件绑定（实例、会话都不可续）。恢复出的标签先按内置建好；这里等插件
 * 候选加载完，按扩展名与当前偏好重走打开时的插件分支（`pluginEditorAction`）：记住的插件仍可用
 * 就把标签切回插件主体，否则保留内置。内置不支持、恢复时被跳过的文件，只在插件可用时补回标签。
 * 启动时不弹「用插件打开？」；有未保存修改或已有插件主体的标签不动。
 * 这里只改绑定、不开会话：恢复出的插件标签第一次被显示（占位槽登记）时才进保活登记、开会话，
 * 没切到过的标签不占保活名额。
 *
 * 不 import `editorStore`（经 stores 调用，避免成环）：读写通过调用方传入的 get / set。
 */
import { isFileTab, type EditorTab } from "../../stores/editorTabs";
import { pluginEditorAction } from "../open-with/resolveOpenAction";
import { readOpenWithPrefs } from "../open-with/openWithPrefs";
import { extOfPath } from "../open-with/openChoices";
import { candidatesForExt, type PluginEditorCandidate } from "./pluginEditorCatalog";
import { rememberedForExt } from "./pluginEditorPrefs";
import { whenPluginEditorCandidatesLoaded } from "./pluginEditorStore";
import { applyOpenPluginEditor } from "./pluginEditorTabActions";

interface RestoreStore {
  tabs: EditorTab[];
  activeKey: string | null;
}

export interface PluginRestoreAccess {
  get: () => RestoreStore;
  set: (updater: (s: RestoreStore) => Partial<RestoreStore>) => void;
}

/** 某路径启动时应绑定的插件编辑器；null = 用内置（或跳过）。 */
export function restoredPluginBinding(
  path: string,
  candidates: readonly PluginEditorCandidate[],
): { pluginId: string; editorId: string } | null {
  const ext = extOfPath(path);
  const action = pluginEditorAction(path, false, {
    prefs: readOpenWithPrefs(),
    editorVisible: true,
    pluginEditor: {
      candidates: candidatesForExt(candidates, ext),
      remembered: rememberedForExt(ext),
    },
  });
  return action?.kind === "pluginEditor"
    ? { pluginId: action.pluginId, editorId: action.editorId }
    : null;
}

/** 纯变换：已恢复的标签按偏好切插件；被跳过的路径有可用插件时追加插件标签。 */
export function rebindRestoredTabs(
  tabs: EditorTab[],
  skipped: readonly string[],
  candidates: readonly PluginEditorCandidate[],
): { tabs: EditorTab[]; added: string[] } {
  let next = tabs;
  const added: string[] = [];
  for (const tab of tabs) {
    if (!isFileTab(tab) || tab.pluginEditor || tab.dirty) continue;
    const binding = restoredPluginBinding(tab.path, candidates);
    if (binding) next = applyOpenPluginEditor(next, tab.path, binding.pluginId, binding.editorId);
  }
  for (const path of skipped) {
    if (next.some((t) => isFileTab(t) && t.path === path)) continue;
    const binding = restoredPluginBinding(path, candidates);
    if (!binding) continue;
    next = applyOpenPluginEditor(next, path, binding.pluginId, binding.editorId);
    added.push(path);
  }
  return { tabs: next, added };
}

/**
 * 启动恢复收尾时调用（不阻塞恢复）。`active` 是快照里的激活项：它若是补回的插件标签、且用户
 * 还没切走恢复时的激活项，就把它激活。
 */
export async function restorePluginEditorTabs(
  access: PluginRestoreAccess,
  skipped: readonly string[],
  active: string | null,
): Promise<void> {
  const activeAtRestore = access.get().activeKey;
  const candidates = await whenPluginEditorCandidatesLoaded();
  if (candidates.length === 0) return;
  access.set((s) => {
    const { tabs, added } = rebindRestoredTabs(s.tabs, skipped, candidates);
    if (tabs === s.tabs) return {};
    const focus = active && added.includes(active) && s.activeKey === activeAtRestore;
    return focus ? { tabs, activeKey: active } : { tabs };
  });
}
