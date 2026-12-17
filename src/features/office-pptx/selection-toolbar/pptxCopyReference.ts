/**
 * 把 PPT 引用写进剪贴板：text/plain 放文字，再加 office 引用 MIME（粘进输入框就是引用 chip）。
 * 右键「复制」、Ctrl+C 和选区工具栏的「复制」都走这里，写出来的是同一份。
 */
import { OFFICE_REF_MIME, serializeOfficeRef } from "../../../components/Chat/chatInput";
import type { PptxBuiltReference } from "./pptxSelectionReference";

export function writeBuiltReference(clipboardData: DataTransfer, built: PptxBuiltReference) {
  clipboardData.setData(OFFICE_REF_MIME, serializeOfficeRef(built.ref));
  clipboardData.setData("text/plain", built.plain);
}

/**
 * 借一次 copy 事件写入引用。copy 事件派发给「DOM 选区所在的元素」而不是焦点所在的元素；
 * 在画布上按下鼠标时不让浏览器动选区（要画框），选区可能还留在编辑器外面（比如对话输入框），
 * 事件就不会经过编辑器根节点。所以在 document 的捕获阶段接这一次。
 * 不截断传播：window 上的剪贴板旁路（右键「粘贴」靠它还原引用）要看到这次写入。
 */
export function copyBuiltReference(built: PptxBuiltReference | null): boolean {
  if (!built) return false;
  let written = false;
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    writeBuiltReference(event.clipboardData, built);
    written = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") && written;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}
