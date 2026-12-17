/**
 * Monaco 侧的结构化引用桥接：复制时把选区写成结构化引用 + 纯文本双格式，
 * 以及引用回跳时把指定行范围滚到视图中心并选中高亮。
 *
 * 属于懒加载 monaco chunk 的一部分；只引用 `chatInput/codeReference` 的纯逻辑，
 * 不反向拉入聊天输入框的 DOM / chip 代码。
 */
import * as monaco from "monaco-editor";
import { useEffect, useRef, type RefObject } from "react";
import {
  buildCodeReference,
  serializeCodeRef,
  CODE_REF_MIME,
} from "../Chat/chatInput/codeReference";
import { languageForPath } from "./languageMap";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  markRevealConsumed,
  usePendingReveal,
} from "../../features/editor/markdown-reveal/pendingReveal";

const PLAIN_MIME = "text/plain";

/**
 * 在编辑器宿主节点上拦截 copy：非空选区时改写剪贴板为「纯文本 +
 * 自定义引用 MIME」双格式，空选区放行 Monaco 默认行为。
 *
 * 用捕获阶段 + `stopImmediatePropagation` 抢在 Monaco 自身 copy 之前接管，
 * 同时仍写入 `text/plain` 以保证粘贴到外部应用为普通代码文本。
 *
 * 返回解绑函数。
 */
export function attachCodeReferenceCopy(
  host: HTMLElement,
  editor: monaco.editor.IStandaloneCodeEditor,
  path: string,
): () => void {
  const onCopy = (e: ClipboardEvent) => {
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (!model || !selection || selection.isEmpty()) return;
    const text = model.getValueInRange(selection);
    if (!text) return;

    // Monaco 选区落在下一行行首（endColumn===1）时，最后一行并未真正选中。
    let endLine = selection.endLineNumber;
    if (selection.endColumn === 1 && endLine > selection.startLineNumber) endLine -= 1;

    const workspaceRoot = useWorkspaceStore.getState().state?.active_workspace?.path ?? null;
    const ref = buildCodeReference({
      absPath: path,
      startLine: selection.startLineNumber,
      endLine,
      text,
      languageId: languageForPath(path),
      workspaceRoot,
    });

    if (!e.clipboardData) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData.setData(PLAIN_MIME, text);
    e.clipboardData.setData(CODE_REF_MIME, serializeCodeRef(ref));
  };
  host.addEventListener("copy", onCopy, true);
  return () => host.removeEventListener("copy", onCopy, true);
}

/** 把 [startLine, endLine] 滚动到视图中心并选中，作为回跳高亮。行号按现盘行数夹取。 */
export function applyReveal(
  editor: monaco.editor.IStandaloneCodeEditor,
  startLine: number,
  endLine: number,
): void {
  const model = editor.getModel();
  if (!model) return;
  const lastLine = model.getLineCount();
  const start = Math.max(1, Math.min(startLine, lastLine));
  const end = Math.max(start, Math.min(endLine, lastLine));
  const range = new monaco.Range(start, 1, end, model.getLineMaxColumn(end));
  editor.revealRangeInCenter(range);
  editor.setSelection(range);
  editor.focus();
}

/**
 * 引用 chip 回跳：当 revealRequest 命中本文件时滚到对应行并高亮选中（{@link applyReveal}）。
 * 同一请求只执行一次，重新挂载或切回该文件时不重放已被执行过的旧请求（见 usePendingReveal）。
 */
export function useMonacoReveal(
  editorRef: RefObject<monaco.editor.IStandaloneCodeEditor | null>,
  path: string,
): void {
  const revealRequest = usePendingReveal(path);
  const handledRevealRef = useRef<number | null>(null);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !revealRequest || handledRevealRef.current === revealRequest.nonce) return;
    handledRevealRef.current = revealRequest.nonce;
    markRevealConsumed(revealRequest.nonce);
    applyReveal(editor, revealRequest.startLine, revealRequest.endLine);
  }, [editorRef, revealRequest]);
}
