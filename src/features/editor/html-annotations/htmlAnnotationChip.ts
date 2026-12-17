import { tEditor } from "../../../i18n/t";
import {
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
  CHIP_NEUTRAL_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import { useEditorStore } from "../../../stores/editorStore";
import { HTML_ANNOTATION_KIND } from "../../../generated/htmlAnnotationProtocol";
import { HTML_ANNOTATION_REF_ATTR } from "./constants";
import {
  clipText,
  htmlAnnotationFileName,
  serializeHtmlAnnotationRef,
  type HtmlAnnotation,
} from "./htmlAnnotationReference";

export const HTML_ANNOTATION_CHIP_CLASS = `${CHIP_NEUTRAL_CLASS} cursor-pointer`;
/** chip 上评论预览的字数。 */
const COMMENT_PREVIEW_CHARS = 24;

/** lucide `mouse-pointer-click`，与预览工具条上的注释按钮同一图形。 */
const POINTER_ICON_SVG_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/></svg>';

/** chip / pill 上的主标签：`#1 h1`；框选为 `#2 区域`，有元素提示时 `#2 区域 · div`。 */
export function htmlAnnotationLabel(annotation: HtmlAnnotation): string {
  const { id, tag } = annotation;
  if (annotation.kind !== HTML_ANNOTATION_KIND.AREA) {
    return tEditor("htmlAnnotate.chipLabel", { id, tag });
  }
  return tag
    ? tEditor("htmlAnnotate.chipLabelAreaHint", { id, tag })
    : tEditor("htmlAnnotate.chipLabelArea", { id });
}

export function htmlAnnotationMeta(annotation: HtmlAnnotation): string {
  return clipText(annotation.comment, COMMENT_PREVIEW_CHARS);
}

/** 悬停：文件、选择器与完整评论，让用户知道发了什么。 */
export function htmlAnnotationTooltip(annotation: HtmlAnnotation): string {
  return [
    htmlAnnotationFileName(annotation),
    annotation.selector,
    annotation.comment,
    annotation.screenshot ? tEditor("htmlAnnotate.withScreenshot") : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 点 chip / pill：在编辑器里打开被注释的 HTML 文件。 */
export function revealHtmlAnnotation(annotation: HtmlAnnotation): void {
  void useEditorStore.getState().openFile(annotation.file);
}

/** 输入框里的注释 chip：图标 + `#n tag` + 评论预览 + ×。 */
export function createHtmlAnnotationChip(annotation: HtmlAnnotation): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(HTML_ANNOTATION_REF_ATTR, serializeHtmlAnnotationRef(annotation));
  chip.contentEditable = "false";
  chip.className = `${CHIP_NEUTRAL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.title = htmlAnnotationTooltip(annotation);

  const icon = document.createElement("span");
  icon.className = "inline-flex shrink-0 pointer-events-none";
  icon.innerHTML = POINTER_ICON_SVG_HTML;
  chip.appendChild(icon);

  const label = document.createElement("span");
  label.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  label.textContent = htmlAnnotationLabel(annotation);
  chip.appendChild(label);

  const meta = document.createElement("span");
  meta.className = `${CHIP_META_CLASS} pointer-events-none`;
  meta.textContent = htmlAnnotationMeta(annotation);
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
    revealHtmlAnnotation(annotation);
  });
  return chip;
}
