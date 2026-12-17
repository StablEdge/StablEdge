/**
 * 画布上的标注高亮：放进画布（和选中框同一坐标系），本页的对象标注画一圈对应颜色的框，
 * 文字标注走 CSS Custom Highlight（和 Markdown 标注同一套颜色样式），不往文字里插节点。
 * 整层不接收指针事件，不影响点对象、拖框和打字。
 */
import { useEffect, useId, useState } from "react";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import {
  clearOwner,
  setOwnerHighlights,
} from "../../editor/markdown-annotations/annotationHighlights";
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";
import "../../editor/markdown-annotations/annotations.css";
import { EDITOR_ANNOTATION_FILL_VAR } from "../../editor/selection-toolbar";
import {
  PPTX_ANNOTATION_FRAME_BORDER_CLASS,
  PPTX_ANNOTATION_FRAME_BORDER_PX,
  PPTX_ANNOTATION_FRAME_FILL_PCT,
  PPTX_ANNOTATION_HIGHLIGHT_OWNER_PREFIX,
} from "./constants";
import { objectFrames, textRangesByColor } from "./pptxAnnotationHighlight";
import { annotationsOnSlide, type PptxAnnotation } from "./pptxAnnotationList";

interface PptxAnnotationCanvasLayerProps {
  annotations: readonly PptxAnnotation[];
  slideIndex: number;
  /** 本页渲染项（与画布同一次渲染算出的），对象框按它的位置画。 */
  items: readonly PptxRenderItem[];
}

function frameFill(color: AnnotationColor): string {
  return `color-mix(in srgb, var(${EDITOR_ANNOTATION_FILL_VAR[color]}) ${PPTX_ANNOTATION_FRAME_FILL_PCT}%, transparent)`;
}

export function PptxAnnotationCanvasLayer({
  annotations,
  slideIndex,
  items,
}: PptxAnnotationCanvasLayerProps) {
  const owner = `${PPTX_ANNOTATION_HIGHLIGHT_OWNER_PREFIX}${useId()}`;
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const onSlide = annotationsOnSlide(annotations, slideIndex);
  const canvas = anchor?.parentElement ?? null;

  // 不给依赖：画布文字随打字、撤销、换页随时会变，每次渲染都按锚点重新找一遍（条数很少）。
  useEffect(() => {
    if (canvas) setOwnerHighlights(owner, textRangesByColor(canvas, onSlide));
  });
  useEffect(() => () => clearOwner(owner), [owner]);

  return (
    <>
      <span ref={setAnchor} hidden aria-hidden="true" data-pptx-annotation-anchor="" />
      {objectFrames(onSlide, items).map(({ key, color, item }) => (
        <div
          key={key}
          data-testid="pptx-annotation-frame"
          data-color={color}
          className={`pointer-events-none absolute rounded-sm ${PPTX_ANNOTATION_FRAME_BORDER_CLASS[color]}`}
          style={{
            left: item.box.leftPx,
            top: item.box.topPx,
            width: item.box.widthPx,
            height: item.box.heightPx,
            borderWidth: PPTX_ANNOTATION_FRAME_BORDER_PX,
            backgroundColor: frameFill(color),
          }}
        />
      ))}
    </>
  );
}
