import type { CodeReference, ContextReference, OfficeReference } from "../../entities/chat";
import {
  createCodeReferenceChip,
  createOfficeReferenceChip,
} from "../../components/Chat/chatInput/chipFactory";
import { createContextReferenceChip } from "../../components/Chat/chatInput/contextReferenceChip";
import type { TerminalReference } from "../terminal-workspace/selection/terminalReference";
import { createTerminalRefChip } from "../terminal-workspace/selection/terminalRefChip";
import type { AnnotationReference } from "../editor/markdown-annotations/annotationReference";
import { createAnnotationRefChip } from "../editor/markdown-annotations/annotationRefChip";
import type { HtmlAnnotation } from "../editor/html-annotations/htmlAnnotationReference";
import { createHtmlAnnotationChip } from "../editor/html-annotations/htmlAnnotationChip";

/**
 * 写进输入框的一段内容：纯文字、文件行范围引用或终端选区引用。行范围引用落成与编辑器
 * 复制粘贴同款的引用块（文件名 + L12-L28，可回跳），随消息以结构化引用发给 Agent；
 * 终端引用落成 `<terminal:{...}>` chip；对话引用落成 `<conversation:...>` chip，
 * 让「引用到新对话」不必依赖拖拽投递；Markdown 标注引用落成 `<annotations:{...}>` chip；
 * Office 引用（Word 段落 / PPT 页与对象）落成与粘贴同款的 office 引用 chip。
 */
export type ComposerPart =
  | { kind: "text"; text: string }
  | { kind: "codeRef"; ref: CodeReference }
  | { kind: "terminalRef"; ref: TerminalReference }
  | { kind: "contextRef"; ref: ContextReference }
  | { kind: "annotationRef"; ref: AnnotationReference }
  | { kind: "htmlAnnotationRef"; ref: HtmlAnnotation }
  | { kind: "officeRef"; ref: OfficeReference };

export type ComposerContent = string | readonly ComposerPart[];

export function isComposerContentEmpty(content: ComposerContent): boolean {
  if (typeof content === "string") return !content.trim();
  return !content.some((part) => part.kind !== "text" || part.text.trim());
}

function partNode(part: ComposerPart): Node {
  if (part.kind === "codeRef") return createCodeReferenceChip(part.ref);
  if (part.kind === "terminalRef") return createTerminalRefChip(part.ref);
  if (part.kind === "contextRef") return createContextReferenceChip(part.ref);
  if (part.kind === "annotationRef") return createAnnotationRefChip(part.ref);
  if (part.kind === "htmlAnnotationRef") return createHtmlAnnotationChip(part.ref);
  if (part.kind === "officeRef") return createOfficeReferenceChip(part.ref);
  return document.createTextNode(part.text);
}

/** 内容 → 输入框 DOM 节点；以引用块结尾时补一个空格，光标放在它后面才能接着打字。 */
export function composerNodes(content: ComposerContent): Node[] {
  if (typeof content === "string") return content ? [document.createTextNode(content)] : [];
  const nodes: Node[] = content.map(partNode);
  if (content.length > 0 && content[content.length - 1].kind !== "text") {
    nodes.push(document.createTextNode(" "));
  }
  return nodes;
}
