import type { TFunction } from "i18next";
import type { CodeReference } from "../../../entities/chat";
import type { ComposerContent, ComposerPart } from "../../chat/composerContent";
import type { MarkdownAnnotation } from "./annotationFormat";
import { QUOTE_PREVIEW_CHARS } from "./constants";

const QUOTE_LINE_PREFIX = "> ";
/** 写进输入框的是纯文本：路径里的 `/` 等字符不能被转成 HTML 实体。 */
const PLAIN_TEXT = { interpolation: { escapeValue: false } } as const;
/** 机翻语言包会吃掉标签末尾的空格；半角冒号结尾时补一个，全角冒号不需要。 */
const HALF_WIDTH_COLON_END_RE = /:$/;

/** 「备注：」标签（Office 编辑器的标注也这样拼）。 */
export function noteLabel(t: TFunction): string {
  const label = t("annotations.chatNoteLabel");
  return HALF_WIDTH_COLON_END_RE.test(label) ? `${label} ` : label;
}

/** 原文落成 Markdown 引用块（每行前加 `> `）。 */
export function quoteLines(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => QUOTE_LINE_PREFIX + line)
    .join("\n");
}

/**
 * 把备注拼成发给 Agent 的文字：文件名 + 每条「引用原文 + 备注」。
 * 引用用 Markdown 引用块，Agent 能据此在文件里找到要改的位置。
 */
export function annotationsToChatText(
  fileName: string,
  annotations: readonly MarkdownAnnotation[],
  t: TFunction,
): string {
  const label = noteLabel(t);
  const blocks = annotations.map((annotation) => {
    const note = annotation.note.trim();
    const quote = quoteLines(annotation.quote);
    return note ? `${quote}\n${label}${note}` : quote;
  });
  return [t("annotations.chatHeader", { file: fileName, ...PLAIN_TEXT }), ...blocks].join("\n\n");
}

export interface AnnotationWithRef {
  annotation: MarkdownAnnotation;
  /** 原文对应的源文件行范围；对不上时为 null。 */
  ref: CodeReference | null;
}

/**
 * 备注 → 写进输入框的内容：原文落成与编辑器复制同款的行范围引用块，备注跟在后面。
 * 一条都对不上行号时退回带出处的引用文字。
 */
export function annotationsToChatContent(
  fileName: string,
  entries: readonly AnnotationWithRef[],
  t: TFunction,
): ComposerContent {
  if (!entries.some((entry) => entry.ref)) {
    return annotationsToChatText(
      fileName,
      entries.map((entry) => entry.annotation),
      t,
    );
  }
  const label = noteLabel(t);
  const parts: ComposerPart[] = [];
  entries.forEach(({ annotation, ref }, index) => {
    if (index > 0) parts.push({ kind: "text", text: "\n" });
    const note = annotation.note.trim();
    if (ref) {
      parts.push({ kind: "codeRef", ref });
      if (note) parts.push({ kind: "text", text: ` ${label}${note}` });
    } else {
      const quote = quoteLines(annotation.quote);
      parts.push({ kind: "text", text: note ? `${quote}\n${label}${note}` : quote });
    }
  });
  return parts;
}

/**
 * 预览里选中的一段文字 → 发给对话的文字：出处 + 引用块。
 * 带上文件路径，Agent 需要更多上下文时可以自己去读这个文件。
 */
export function selectionToChatText(filePath: string, text: string, t: TFunction): string {
  const quote = quoteLines(text);
  if (!filePath) return quote;
  return `${t("annotations.selectionHeader", { file: filePath, ...PLAIN_TEXT })}\n${quote}`;
}

/** 列表和气泡里显示的原文摘录：压成一行并截断。 */
export function quotePreview(quote: string): string {
  const flat = quote.replace(/\s+/g, " ").trim();
  return flat.length > QUOTE_PREVIEW_CHARS ? `${flat.slice(0, QUOTE_PREVIEW_CHARS)}…` : flat;
}
