import type * as monaco from "monaco-editor";

let activeEditor: monaco.editor.IStandaloneCodeEditor | null = null;

/** Monaco 编辑器注册：供编辑器栏放大镜触发原生 Find。 */
export function registerActiveMonacoEditor(
  editor: monaco.editor.IStandaloneCodeEditor,
): () => void {
  activeEditor = editor;
  return () => {
    if (activeEditor === editor) activeEditor = null;
  };
}

export function openActiveMonacoFind(): boolean {
  const action = activeEditor?.getAction("actions.find");
  if (!action) return false;
  void action.run();
  return true;
}
