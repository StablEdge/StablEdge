/**
 * 输入框粘贴里与「文本形态」有关的规则，按优先级：
 * 1. Ctrl/⌘+Shift+V：原样粘文本，不做任何 chip 转换；
 * 2. 本应用输入框复制出的内容：按 marker 还原 chip；
 * 3. 文件工作区复制的条目：交给调用方按拖入流程落成附件。
 * 之后是结构化引用 MIME（{@link pasteStructuredRef}）；剪贴板文件 / 图片仍由 `useChatAttachments.handlePaste`
 * 处理；链接转 chip 放在它们之后（见 {@link pasteLinkChip}），避免抢走图片等更具体的内容。
 */
import type React from "react";
import {
  createCodeReferenceChip,
  createOfficeReferenceChip,
  type AttachedFile,
} from "../../../components/Chat/chatInput/chipFactory";
import { CODE_REF_MIME, parseCodeRef } from "../../../components/Chat/chatInput/codeReference";
import {
  OFFICE_REF_MIME,
  parseOfficeRef,
} from "../../../components/Chat/chatInput/officeReference";
import { createContextReferenceChip } from "../../../components/Chat/chatInput/contextReferenceChip";
import { pasteComposerClipboard } from "./composerClipboard";
import { consumePlainPaste, linkReferenceFromText } from "./linkPaste";
import { matchWorkspaceFileCopy } from "./workspaceFileClipboard";
import { insertPastedText } from "./pasteText";
import { pasteChipAtCaret } from "./pasteUndo";
import { stripNul } from "../../../shared/format/nulChar";

const PLAIN_MIME = "text/plain";

/** 粘贴处理只用到这两项；右键菜单读系统剪贴板拼出同样形状的对象（见 `menuPaste`）。 */
export type PasteEventLike = Pick<React.ClipboardEvent, "clipboardData" | "preventDefault">;

export type EarlyPasteResult =
  | { kind: "none" }
  | { kind: "handled"; files: AttachedFile[] }
  | { kind: "workspaceFiles"; paths: string[] };

export function plainTextOf(event: PasteEventLike): string {
  return stripNul(event.clipboardData?.getData(PLAIN_MIME) ?? "");
}

/** `onLargeText`：Ctrl+Shift+V 粘贴的文本超过阈值时同样交给它存附件，见 `pasteText`。 */
export function handleEarlyPaste(
  event: PasteEventLike,
  el: HTMLElement | null,
  onLargeText?: (text: string) => void,
): EarlyPasteResult {
  const text = plainTextOf(event);
  if (consumePlainPaste()) {
    event.preventDefault();
    insertPastedText(el, text, onLargeText);
    return { kind: "handled", files: [] };
  }
  const files = el ? pasteComposerClipboard(event, el) : null;
  if (files) return { kind: "handled", files };
  const paths = matchWorkspaceFileCopy(text);
  if (paths) {
    event.preventDefault();
    return { kind: "workspaceFiles", paths };
  }
  return { kind: "none" };
}

/**
 * 来自 Office / 代码编辑器选区复制的自定义 MIME：在光标处插入引用 chip（自成一步撤销）。
 * Office 引用优先；解析不出的 MIME 当作没有。返回是否已处理（处理时已 preventDefault）。
 */
export function pasteStructuredRef(event: PasteEventLike, el: HTMLElement | null): boolean {
  const officeRaw = event.clipboardData?.getData(OFFICE_REF_MIME);
  const officeRef = officeRaw ? parseOfficeRef(officeRaw) : null;
  const codeRaw = officeRef ? null : event.clipboardData?.getData(CODE_REF_MIME);
  const codeRef = codeRaw ? parseCodeRef(codeRaw) : null;
  if (!officeRef && !codeRef) return false;
  event.preventDefault();
  if (el && officeRef) pasteChipAtCaret(el, createOfficeReferenceChip(officeRef));
  else if (el && codeRef) pasteChipAtCaret(el, createCodeReferenceChip(codeRef));
  return true;
}

/** 整段文本是一条链接时插入网页引用 chip；返回是否已处理。调用方已 preventDefault。 */
export function pasteLinkChip(text: string, el: HTMLElement | null): boolean {
  const link = el ? linkReferenceFromText(text) : null;
  if (!link || !el) return false;
  pasteChipAtCaret(el, createContextReferenceChip(link));
  return true;
}
