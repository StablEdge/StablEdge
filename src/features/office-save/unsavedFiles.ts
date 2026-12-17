/**
 * 关闭确认覆盖的「未保存文件」：Office 文档，以及内置编辑器里的文本类文件（文本、代码、
 * Markdown、SVG 源码等）。确认框选「保存 / 不保存」时按文件类型分派到这里。
 *
 * 插件编辑器标签不在此列：它的正文在插件里，关闭时由插件自己的离开确认（`guardPluginClose`）处理。
 */
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { discardOfficeDraft, saveOfficeDraft } from "./officeSaveService";

function fileTabAt(path: string): FileEditorTab | null {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  return tab && isFileTab(tab) ? tab : null;
}

/** 走 Office 草稿保存的路径；找不到标签时也按 Office 处理（保持原有 Office 确认的行为）。 */
function isOfficePath(path: string): boolean {
  const tab = fileTabAt(path);
  return !tab || tab.fileKind === "office";
}

/** `paths`（缺省为全部打开的文件标签）里有未保存修改的文件路径。 */
export function dirtyFilePaths(paths?: readonly string[]): string[] {
  const scope = paths ? new Set(paths) : null;
  return useEditorStore
    .getState()
    .tabs.filter(
      (tab): tab is FileEditorTab =>
        isFileTab(tab) && tab.dirty && !tab.pluginEditor && (scope === null || scope.has(tab.path)),
    )
    .map((tab) => tab.path);
}

/**
 * 保存一个未保存文件。内置编辑器的保存失败时不抛错、只把原因记在标签上，
 * 这里保存后仍是未保存就当失败抛出，交给确认框显示原因。
 */
export async function saveUnsavedFile(path: string): Promise<void> {
  if (isOfficePath(path)) {
    await saveOfficeDraft(path);
    return;
  }
  await useEditorStore.getState().save(path);
  const after = fileTabAt(path);
  if (after?.dirty) throw new Error(after.error ?? after.name);
}

/** 选「不保存」：Office 丢草稿；文本类文件撤回到磁盘原文、清未保存标记。磁盘内容都不变。 */
export function discardUnsavedFile(path: string): void {
  if (isOfficePath(path)) {
    discardOfficeDraft(path);
    return;
  }
  useEditorStore.getState().revert(path);
}
