/**
 * Excel 带引用复制：text/plain（制表符分隔）+ office 引用 MIME，粘到对话输入框就是引用 chip。
 * 网格自己的 Ctrl+C 和选区工具栏的「复制」写同一份。
 */
import { OFFICE_REF_MIME, serializeOfficeRef } from "../../../components/Chat/chatInput";
import type { OfficeReference } from "../../../entities/chat";

export function writeXlsxClipboard(
  data: DataTransfer,
  text: string,
  ref: OfficeReference | null,
): void {
  if (ref) data.setData(OFFICE_REF_MIME, serializeOfficeRef(ref));
  data.setData("text/plain", text);
}

/**
 * 从按钮点击里复制：借一次 copy 事件写剪贴板（捕获阶段先写好，后面的处理器不再覆盖）。
 * 环境不给 copy 事件时退回只写文字。成功返回 true。
 */
export function copyXlsxSelection(text: string, ref: OfficeReference | null): boolean {
  let handled = false;
  if (typeof document.execCommand === "function") {
    const onCopy = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      writeXlsxClipboard(event.clipboardData, text, ref);
      handled = true;
    };
    document.addEventListener("copy", onCopy, true);
    try {
      document.execCommand("copy");
    } finally {
      document.removeEventListener("copy", onCopy, true);
    }
  }
  if (handled) return true;
  if (!navigator.clipboard) return false;
  void navigator.clipboard.writeText(text);
  return true;
}
