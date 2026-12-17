import { useId } from "react";
import {
  buildSvgShapeDocument,
  type SvgShapeInput,
} from "../../../../../features/office-editor/shared/drawingml/svgShapeModel";
import { svgDocumentMarkup } from "../../../../../features/office-editor/shared/drawingml/svgMarkup";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";
import { textShapeHasBackground } from "../render/pptxPaintLayers";
import { backgroundSvgInput } from "../render/pptxBackground";
import type { PptxSlideBackground } from "../model/pptxModel";

interface PptxSvgLayerProps {
  /** 一个绘制层里的渲染项，由底到顶；只画其中的图形、图片和文本框的底。 */
  items: PptxRenderItem[];
  widthPx: number;
  heightPx: number;
  scale: number;
  /** 幻灯片背景填充；铺满整页置于所有形状之下，只传给最底下那一层。 */
  background?: PptxSlideBackground | null;
}

function svgInputs(items: PptxRenderItem[]): SvgShapeInput[] {
  const out: SvgShapeInput[] = [];
  for (const item of items) {
    if (item.kind === "graphic") {
      out.push({
        kind: "graphic",
        key: item.key,
        box: item.box,
        fillColor: item.shape.fillColor,
        fillHex: item.shape.fillHex,
        gradient: item.shape.gradient,
        line: item.shape.line,
        effects: item.shape.effects,
        geometry: item.shape.geometry,
        transform: item.shape.transform,
        groupKey: item.shape.groupKey,
        groupEffects: item.shape.groupEffects,
      });
    }
    if (item.kind === "image") {
      out.push({
        kind: "image",
        key: item.key,
        box: item.box,
        dataUrl: item.image.dataUrl,
        name: item.image.name,
        effects: item.image.effects,
        srcRect: item.image.srcRect,
        transform: item.image.transform,
      });
    }
    if (item.kind === "text") {
      const shape = item.shape;
      if (!textShapeHasBackground(shape)) continue;
      out.push({
        kind: "graphic",
        key: `${item.key}-bg`,
        box: item.box,
        fillColor: shape.fillColor,
        fillHex: shape.fillHex,
        gradient: shape.gradient,
        line: shape.line,
        effects: shape.effects,
        geometry: shape.geometry,
        transform: shape.transform,
        groupKey: shape.groupKey,
        groupEffects: shape.groupEffects,
      });
    }
  }
  return out;
}

export function PptxSvgLayer({ items, widthPx, heightPx, scale, background }: PptxSvgLayerProps) {
  const svgIdScope = useId();
  const bgInput = backgroundSvgInput(background ?? null, widthPx, heightPx);
  const inputs = svgInputs(items);
  const markup = svgDocumentMarkup(
    buildSvgShapeDocument(
      bgInput ? [bgInput, ...inputs] : inputs,
      widthPx,
      heightPx,
      scale,
      `editor-${svgIdScope}`,
    ),
  );
  if (!markup) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute left-0 top-0"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
