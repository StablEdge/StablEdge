import type { MouseEvent } from "react";
import { threadIdOfNode } from "../../features/chat/composerInsert";
import { captureExcerpt, type CapturedExcerpt } from "../../features/side-ask/captureExcerpt";
import { mediaTargetOfElement, type MediaTarget } from "../../features/media/menu/mediaTarget";
import { TRAILING_URL_PUNCTUATION } from "../../features/chat/markdown-links/constants";
import { WINDOWS_FILE_RE } from "../../features/chat/markdown-links/windowsPath";

export type ChatResourceTarget =
  | { kind: "url"; value: string }
  | { kind: "path"; value: string }
  | { kind: "media"; media: MediaTarget };

type TextResourceKind = "url" | "path";

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
// 正文里的裸 Windows 文件地址（WINDOWS_FILE_RE，与正文渲染共用字符类）以扩展名收口。
// 文件/目录附件标签另由 data-file-path 精确识别，因此这里不需要猜无扩展名目录的边界。
const POSIX_FILE_RE = /\/(?:[^/:\r\n<>"|?*]+\/)*[^/:\r\n<>"|?*]*\.[A-Za-z0-9]{1,12}/g;

function matchAtOffset(
  text: string,
  offset: number,
  regex: RegExp,
  kind: TextResourceKind,
): ChatResourceTarget | null {
  regex.lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    let value = match[0];
    if (kind === "url") value = value.replace(TRAILING_URL_PUNCTUATION, "");
    const end = start + value.length;
    if (offset >= start && offset <= end) return { kind, value };
  }
  return null;
}

/** 从一段正文和鼠标所在字符位置识别 URL / Windows 文件路径。 */
export function resourceAtTextOffset(text: string, offset: number): ChatResourceTarget | null {
  return (
    matchAtOffset(text, offset, URL_RE, "url") ??
    matchAtOffset(text, offset, WINDOWS_FILE_RE, "path") ??
    matchAtOffset(text, offset, POSIX_FILE_RE, "path")
  );
}

function caretAtPoint(x: number, y: number): { node: Node; offset: number } | null {
  const documentWithCaret = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const range = documentWithCaret.caretRangeFromPoint?.(x, y);
  if (range) return { node: range.startContainer, offset: range.startOffset };
  const position = documentWithCaret.caretPositionFromPoint?.(x, y);
  return position ? { node: position.offsetNode, offset: position.offset } : null;
}

/** 右键时消息区里的选中文字（输入框自带右键菜单，不会走到这里）。 */
export function selectionFromContextMenu(): {
  text: string;
  threadId: string | null;
  excerpt: CapturedExcerpt | null;
} | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  return {
    text,
    threadId: threadIdOfNode(selection.anchorNode),
    excerpt: captureExcerpt(selection),
  };
}

/** 右键事件 → 可操作资源；优先使用结构化 DOM，再回退到光标下的裸文本。 */
export function resourceFromContextMenu(event: MouseEvent): ChatResourceTarget | null {
  const element = event.target instanceof Element ? event.target : null;
  // 图片 / 视频元素优先：它们也可能带 data-file-path（附件 chip）。
  const media = mediaTargetOfElement(element);
  if (media) return { kind: "media", media };
  const fileChip = element?.closest<HTMLElement>("[data-file-path]");
  const filePath = fileChip?.dataset.filePath;
  if (filePath) return { kind: "path", value: filePath };

  // 取 href 原文而不是 `.href`：后者会把 "#"、相对路径按应用页地址补全成
  // http://localhost:1430/...，被误当成网址。
  const href = element?.closest("a[href]")?.getAttribute("href")?.trim();
  if (href && /^https?:\/\//i.test(href)) return { kind: "url", value: href };

  const caret = caretAtPoint(event.clientX, event.clientY);
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
  return resourceAtTextOffset(caret.node.textContent ?? "", caret.offset);
}
