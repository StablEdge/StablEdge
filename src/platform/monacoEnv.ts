/**
 * Monaco worker 装配（离线、Tauri 友好）。
 *
 * 为什么存在：Monaco 默认从 CDN 拉 worker（`MonacoEnvironment.getWorkerUrl`
 * 指向 unpkg），这在 Tauri WebView（`tauri://` / 离线）下必失败。此处改用
 * Vite 的 `?worker` 导入把各 worker **本地打包**，运行期通过
 * `getWorker(_, label)` 按语言返回构造好的 Worker 实例，全程不触网。
 *
 * 该模块有副作用（写 `self.MonacoEnvironment`），必须在任何 `monaco` API
 * 调用**之前** import 一次；MonacoEditor 封装在文件顶部 import
 * 本模块以保证次序。
 */
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";

/** worker label → 构造器；非内置语言回落到通用 editor worker。 */
const WORKER_BY_LABEL: Record<string, new () => Worker> = {
  json: jsonWorker,
  css: cssWorker,
  scss: cssWorker,
  less: cssWorker,
  html: htmlWorker,
  handlebars: htmlWorker,
  razor: htmlWorker,
  typescript: tsWorker,
  javascript: tsWorker,
};

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker: (workerId: string, label: string) => Worker };
  }
}

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    const Ctor = WORKER_BY_LABEL[label] ?? editorWorker;
    return new Ctor();
  },
};
