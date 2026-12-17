// 仅被懒加载的 MonacoEditor 引用，故不会把 monaco 拉进主包。
import * as monaco from "monaco-editor";
import { useEditorStore } from "../../stores/editorStore";
import { MARKER_RECONCILE_DELAY_MS } from "./constants";

const ERROR_SEVERITY = monaco.MarkerSeverity.Error;
const WARNING_SEVERITY = monaco.MarkerSeverity.Warning;

/** model URI（字符串）→ 业务路径，用于把 marker 变更映射回标签/文件树。 */
const pathByUri = new Map<string, string>();
let listening = false;

/** 统计某 model 的 error / warning 级 marker 数并回填到 store。 */
function syncErrors(uri: monaco.Uri): void {
  const path = pathByUri.get(uri.toString());
  if (!path) return;
  const markers = monaco.editor.getModelMarkers({ resource: uri });
  let errorCount = 0;
  let warningCount = 0;
  for (const m of markers) {
    if (m.severity === ERROR_SEVERITY) errorCount += 1;
    else if (m.severity === WARNING_SEVERITY) warningCount += 1;
  }
  useEditorStore.getState().setFileMarkers(path, errorCount, warningCount);
}

/**
 * 注册 model 与业务路径的映射，并确保全局 marker 监听器已安装（幂等）。
 *
 * diagnostics 由各语言 worker 异步产出，监听 `onDidChangeMarkers` 即可在错误
 * 出现/消失时实时刷新名称红标，无需等到保存。
 */
export function registerModelPath(uri: monaco.Uri, path: string): void {
  pathByUri.set(uri.toString(), path);
  // 兜底对账：worker 对干净文件不发 marker 变更事件，打开后主动同步一次，
  // 清除"上轮遗留、本次已修复"的陈旧红名。model 若在此前被释放，syncErrors
  // 因找不到路径而安全 no-op。
  setTimeout(() => syncErrors(uri), MARKER_RECONCILE_DELAY_MS);
  if (listening) return;
  listening = true;
  monaco.editor.onDidChangeMarkers((resources) => {
    for (const uri of resources) syncErrors(uri);
  });
}

/**
 * 解绑 model ↔ 路径映射（model 释放前调用）。
 *
 * **刻意不清零错误计数**：先从 `pathByUri` 摘除该 uri，使随后 `model.dispose()`
 * 触发的 `onDidChangeMarkers`（marker 归零）在 `syncErrors` 里因找不到路径而被
 * 忽略，从而把最近一次的错误数保留在 store 中——文件树在标签/编辑器关闭后仍
 * 显示红标，直到该文件被重新打开并重新校验。
 */
export function unregisterModelPath(uri: monaco.Uri): void {
  pathByUri.delete(uri.toString());
}
