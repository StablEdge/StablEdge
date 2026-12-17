// 仅被懒加载的 MonacoEditor 引用，故不会把 monaco 拉进主包。
import * as monaco from "monaco-editor";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, type EditorTab } from "../../stores/editorTabs";
import { languageForPath } from "./languageMap";
import { registerModelPath, unregisterModelPath } from "./monacoMarkers";
import { safeDispose } from "./safeDispose";

/**
 * 文件标签的 Monaco model 与视图状态缓存。
 *
 * 与 VS Code 同一思路：标签开着，model（连同其撤销栈与语法着色结果）和视图状态（光标 /
 * 滚动 / 折叠）就一直留着；切标签只是在常驻的编辑器实例上换 model，关标签才释放。
 * 若按挂载周期建 / 毁 model，每切一次都要重新着色整份文件，光标、滚动和撤销也随之丢失。
 *
 * 视图状态按路径而非按分屏记录：同一文件出现在两个分屏时共用一份，取舍上够用。
 */
const models = new Map<string, monaco.editor.ITextModel>();
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();
let releaseListenerInstalled = false;

function openFilePaths(tabs: readonly EditorTab[]): Set<string> {
  const paths = new Set<string>();
  for (const tab of tabs) if (isFileTab(tab)) paths.add(tab.path);
  return paths;
}

/**
 * 释放顺序不能动：先 `unregisterModelPath` 再 dispose，使 dispose 触发的 marker 归零被
 * 忽略，文件树在标签关闭后仍保留最近一次的错误红标（见 `monacoMarkers`）。
 */
function releaseModel(path: string): void {
  const model = models.get(path);
  models.delete(path);
  viewStates.delete(path);
  if (!model) return;
  unregisterModelPath(model.uri);
  safeDispose(model);
}

/** 标签关闭 / 重命名 / 账号切换清空标签时，释放不再对应任何文件标签的 model。 */
function ensureReleaseListener(): void {
  if (releaseListenerInstalled) return;
  releaseListenerInstalled = true;
  let lastTabs = useEditorStore.getState().tabs;
  useEditorStore.subscribe((state) => {
    if (state.tabs === lastTabs) return;
    lastTabs = state.tabs;
    const open = openFilePaths(state.tabs);
    for (const path of [...models.keys()]) {
      if (!open.has(path)) releaseModel(path);
    }
  });
}

/** 取该路径的缓存 model；没有则以 `value` 新建并登记 marker 映射。 */
export function acquireModel(path: string, value: string): monaco.editor.ITextModel {
  ensureReleaseListener();
  const cached = models.get(path);
  if (cached && !cached.isDisposed()) return cached;
  const uri = monaco.Uri.file(path);
  safeDispose(monaco.editor.getModel(uri));
  const model = monaco.editor.createModel(value, languageForPath(path), uri);
  registerModelPath(uri, path);
  models.set(path, model);
  return model;
}

export function saveViewState(path: string, editor: monaco.editor.IStandaloneCodeEditor): void {
  if (!models.has(path)) return;
  const state = editor.saveViewState();
  if (state) viewStates.set(path, state);
}

export function restoreViewState(path: string, editor: monaco.editor.IStandaloneCodeEditor): void {
  const state = viewStates.get(path);
  if (state) editor.restoreViewState(state);
}
