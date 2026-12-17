/**
 * PPT 的待提交标注：清单本身由共用的 `useEditorAnnotationSession` 管（只在内存里，换文件清空），
 * 这里只定 PPT 的锚点类型和按页筛选。
 */
import type { EditorAnnotation } from "../../editor/selection-toolbar";
import type { PptxSelectionAnchor } from "./pptxSelectionAnchor";

export type PptxAnnotation = EditorAnnotation<PptxSelectionAnchor>;

/** 某一页上的标注（画高亮用）。 */
export function annotationsOnSlide(
  list: readonly PptxAnnotation[],
  slideIndex: number,
): PptxAnnotation[] {
  return list.filter((annotation) => annotation.anchor.slideIndex === slideIndex);
}
