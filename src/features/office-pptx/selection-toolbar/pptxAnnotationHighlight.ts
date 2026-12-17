/**
 * 标注高亮要画什么（纯函数）：本页对象标注对应哪些框，文字标注在画布里对应哪些 Range。
 * 画的部分在 PptxAnnotationCanvasLayer。
 */
import { objectRefOf } from "../../../components/editor/office/pptx/editing/pptxMarquee";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";
import { PPTX_SELECTION_KIND } from "./constants";
import type { PptxAnnotation } from "./pptxAnnotationList";
import { rangeOfTextAnchor } from "./pptxSelectionAnchor";

export interface PptxObjectFrame {
  key: string;
  color: AnnotationColor;
  item: PptxRenderItem;
}

/** 本页对象标注对应的框；对象已经不在本页（被删了）的不画。 */
export function objectFrames(
  annotations: readonly PptxAnnotation[],
  items: readonly PptxRenderItem[],
): PptxObjectFrame[] {
  const byShapeId = new Map(items.map((item) => [objectRefOf(item).shapeId, item]));
  return annotations.flatMap((annotation) => {
    const { anchor } = annotation;
    if (anchor.kind !== PPTX_SELECTION_KIND.OBJECTS) return [];
    return anchor.shapeIds.flatMap((shapeId) => {
      const item = byShapeId.get(shapeId);
      return item ? [{ key: `${annotation.id}:${shapeId}`, color: annotation.color, item }] : [];
    });
  });
}

/** 本页文字标注按颜色分好的 Range（找不回原文的跳过）。 */
export function textRangesByColor(
  canvas: HTMLElement,
  annotations: readonly PptxAnnotation[],
): Partial<Record<AnnotationColor, Range[]>> {
  const byColor: Partial<Record<AnnotationColor, Range[]>> = {};
  for (const annotation of annotations) {
    if (annotation.anchor.kind !== PPTX_SELECTION_KIND.TEXT) continue;
    const range = rangeOfTextAnchor(canvas, annotation.anchor);
    if (range) (byColor[annotation.color] ??= []).push(range);
  }
  return byColor;
}
