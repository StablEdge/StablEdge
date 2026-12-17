/**
 * 待提交标注 → 对话：拼成「office 引用 chip + 备注」，写进当前对话的输入框，或者在同一个项目里
 * 新建一个对话、预填进它的输入框（不自动发送）。
 */
import type { TFunction } from "i18next";
import type { ComposerPart } from "../../chat/composerContent";
import { askContentInSidePane } from "../../side-ask/sideAsk";
import { noteLabel, quoteLines } from "../markdown-annotations/annotationChat";
import { DEFAULT_ANNOTATION_COLOR } from "../markdown-annotations/constants";
import type { EditorAnnotation, EditorSelectionSnapshot } from "./selectionToolbarTypes";

/** 每条一行：有引用落成 office 引用 chip，备注跟在后面；生成不了引用时退回引用块文字。 */
export function editorAnnotationsToChatContent(
  entries: readonly EditorAnnotation[],
  t: TFunction,
): ComposerPart[] {
  const label = noteLabel(t);
  const parts: ComposerPart[] = [];
  entries.forEach((entry, index) => {
    if (index > 0) parts.push({ kind: "text", text: "\n" });
    const note = entry.note.trim();
    if (entry.ref) {
      parts.push({ kind: "officeRef", ref: entry.ref });
      if (note) parts.push({ kind: "text", text: ` ${label}${note}` });
      return;
    }
    const quote = quoteLines(entry.quote);
    parts.push({ kind: "text", text: note ? `${quote}\n${label}${note}` : quote });
  });
  return parts;
}

/**
 * 「引用到对话」：不建标注，只把这一个选区落成引用。按空备注的标注走同一个拼法，
 * 引用里的定位（Word 段落、PPT 页与对象、Excel 表与区域）与「标注并引用」完全一致。
 */
export function editorSelectionToChatContent(
  selection: Pick<EditorSelectionSnapshot, "ref" | "text">,
  t: TFunction,
): ComposerPart[] {
  const entry: EditorAnnotation = {
    id: "",
    anchor: null,
    ref: selection.ref,
    quote: selection.text,
    note: "",
    color: DEFAULT_ANNOTATION_COLOR,
  };
  return editorAnnotationsToChatContent([entry], t);
}

/**
 * 新建同项目对话并预填，不发送：在聚焦的对话分屏里新开一个对话标签，项目沿用当前对话的项目，
 * 内容等输入框挂载后写进去。复用「在旁边提问」的开对话通道。
 */
export function openAnnotationsInNewChat(
  entries: readonly EditorAnnotation[],
  t: TFunction,
): boolean {
  if (entries.length === 0) return false;
  return askContentInSidePane(editorAnnotationsToChatContent(entries, t), { mode: "into" });
}
