/**
 * 用插件编辑器打开文件：亮起编辑器栏，把该文件的标签切到插件主体。
 * 插件编辑器只在编辑器标签里出现，不进临时预览窗（预览窗没有保存与会话生命周期）。
 */
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { useFileRevealStore } from "../../stores/fileRevealStore";
import { resolveWorkspacePath } from "../../stores/workspacePath";
import { showEditorPane } from "../chat-peek/chatPeekStore";

/**
 * 「用内置编辑器打开」：标签已绑定插件就解绑后按内置路径加载（插件 ↔ 内置互切），
 * 否则照常打开。未保存修改由 store 里的离开确认拦截。
 */
export function openInBuiltinEditor(requestedPath: string): void {
  const path = resolveWorkspacePath(requestedPath);
  useFileRevealStore.getState().reveal(path);
  showEditorPane();
  const editor = useEditorStore.getState();
  const bound = editor.tabs.some((t) => isFileTab(t) && t.path === path && t.pluginEditor);
  void (bound ? editor.openWithBuiltinEditor(path) : editor.openFile(path));
}

export function openPluginEditor(requestedPath: string, pluginId: string, editorId: string): void {
  const path = resolveWorkspacePath(requestedPath);
  useFileRevealStore.getState().reveal(path);
  showEditorPane();
  useEditorStore.getState().openPluginEditor(path, pluginId, editorId);
}
