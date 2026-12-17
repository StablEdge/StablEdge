import type { CodeReference } from "../../../entities/chat";
import {
  buildCodeReference,
  CODE_REF_MIME,
  serializeCodeRef,
} from "../../../components/Chat/chatInput/codeReference";
import { languageForPath } from "../../../components/editor/languageMap";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { locateSourceLines } from "./sourceLines";

const PLAIN_MIME = "text/plain";

/** 选区之前的全部渲染文字，用来区分同一句话在文中的第几处。 */
function textBefore(article: HTMLElement, range: Range): string {
  const probe = document.createRange();
  probe.setStart(article, 0);
  try {
    probe.setEnd(range.startContainer, range.startOffset);
  } catch {
    return "";
  }
  return probe.toString();
}

/**
 * 预览里的一段选区 → 与编辑器复制同款的文件行范围引用（文件名 + L12-L28）。
 * 没有文件路径（如云端预览）或对不上源文件行号时返回 null，调用方退回纯文字。
 */
export function markdownSourceReference(
  article: HTMLElement,
  range: Range,
  selected: string,
  source: string,
  filePath: string,
): CodeReference | null {
  if (!filePath || !article.contains(range.startContainer)) return null;
  const lines = locateSourceLines(source, selected, textBefore(article, range));
  if (!lines) return null;
  return buildCodeReference({
    absPath: filePath,
    ...lines,
    languageId: languageForPath(filePath),
    workspaceRoot: useWorkspaceStore.getState().state?.active_workspace?.path ?? null,
  });
}

/** 把引用写进 copy 事件的剪贴板：纯文字给外部应用，引用 MIME 给本应用输入框粘成引用块。 */
export function writeReferenceToClipboard(
  data: DataTransfer,
  text: string,
  ref: CodeReference,
): void {
  data.setData(PLAIN_MIME, text);
  data.setData(CODE_REF_MIME, serializeCodeRef(ref));
}

/**
 * 按钮触发的复制：借一次 copy 事件写入双格式（Clipboard API 写不了自定义 MIME）；
 * 环境不支持时退回只写纯文字。不截断传播：window 上的剪贴板旁路（右键「粘贴」靠它还原
 * 引用）要在冒泡阶段看到这次写入。
 */
export function copyWithReference(text: string, ref: CodeReference | null): void {
  let handled = false;
  if (ref && typeof document.execCommand === "function") {
    const onCopy = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      event.preventDefault();
      writeReferenceToClipboard(event.clipboardData, text, ref);
      handled = true;
    };
    document.addEventListener("copy", onCopy, true);
    try {
      document.execCommand("copy");
    } finally {
      document.removeEventListener("copy", onCopy, true);
    }
  }
  if (!handled) void navigator.clipboard.writeText(text);
}
