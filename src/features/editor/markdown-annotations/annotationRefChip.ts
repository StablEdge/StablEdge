import { tEditor } from "../../../i18n/t";
import {
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
  CHIP_NEUTRAL_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import { formatLineRange } from "../../../components/Chat/chatInput/codeReference";
import { revealCodeReference } from "../../../components/editor/revealCodeReference";
import {
  annotationRefFileName,
  serializeAnnotationRef,
  type AnnotationReference,
} from "./annotationReference";
import { ANNOTATION_REF_ATTR } from "./constants";

export const ANNOTATION_REF_CHIP_CLASS = `${CHIP_NEUTRAL_CLASS} cursor-pointer`;

/** lucide `message-square-text`，与预览里的标注按钮同一图形。 */
const ANNOTATION_ICON_SVG_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/></svg>';

export function annotationRefCount(ref: AnnotationReference): string {
  return tEditor("annotations.refCount", { count: ref.threads.length });
}

/** 悬停：文件路径 + 每条「标注行 → 正文行」，让用户知道发了什么。 */
export function annotationRefTooltip(ref: AnnotationReference): string {
  const rows = ref.threads.map((thread) =>
    tEditor("annotations.refRow", {
      lines: formatLineRange(thread.lines[0], thread.lines[1]),
      target: thread.targetLines
        ? formatLineRange(thread.targetLines[0], thread.targetLines[1])
        : tEditor("annotations.refNoTarget"),
      interpolation: { escapeValue: false },
    }),
  );
  return [ref.file, ...rows].join("\n");
}

/** 跳到第一条标注的正文位置；对不上正文时跳到它在备注块里的行。 */
export function revealAnnotationRef(ref: AnnotationReference): void {
  const first = ref.threads[0];
  if (!first) return;
  const [start, end] = first.targetLines ?? first.lines;
  revealCodeReference(ref.file, start, end);
}

/** 输入框里的标注引用 chip：图标 + 文件名 + 条数 + ×。 */
export function createAnnotationRefChip(ref: AnnotationReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(ANNOTATION_REF_ATTR, serializeAnnotationRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_NEUTRAL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.title = annotationRefTooltip(ref);

  const icon = document.createElement("span");
  icon.className = "inline-flex shrink-0 pointer-events-none";
  icon.innerHTML = ANNOTATION_ICON_SVG_HTML;
  chip.appendChild(icon);

  const name = document.createElement("span");
  name.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  name.textContent = annotationRefFileName(ref);
  chip.appendChild(name);

  const meta = document.createElement("span");
  meta.className = `${CHIP_META_CLASS} pointer-events-none`;
  meta.textContent = annotationRefCount(ref);
  chip.appendChild(meta);

  const close = document.createElement("span");
  close.className = CHIP_CLOSE_CLASS;
  close.innerHTML = "&times;";
  chip.appendChild(close);

  chip.addEventListener("click", (event) => {
    if (chip.parentElement?.getAttribute("aria-readonly") === "true") return;
    event.stopPropagation();
    if (event.target === close) {
      const editable = chip.parentElement;
      chip.remove();
      editable?.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    revealAnnotationRef(ref);
  });
  return chip;
}
