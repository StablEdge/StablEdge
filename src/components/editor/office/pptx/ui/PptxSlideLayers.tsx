/**
 * 当前页的全部内容，按绘制层由底到顶画出来。
 *
 * 每一层先画 SVG（图形、图片、文本框的底），再画 HTML（表格、图表、文本框里的字）；
 * 层怎么分见 `buildPaintLayers`。都是画布里绝对定位的兄弟节点，谁在 DOM 里靠后谁在上面。
 * 页面背景只跟最底下那一层的 SVG 一起画。
 */
import { Fragment } from "react";
import { PPTX_ANCHOR, type PptxAnchor } from "../constants";
import { isParagraphSelected, type PptxSelection } from "../editing/pptxSelection";
import type { PptxSlide } from "../model/pptxModel";
import { buildPaintLayers } from "../render/pptxPaintLayers";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";
import { PptxChartLayer } from "./PptxChartLayer";
import { PptxParagraphRow, type ParagraphRunEdit } from "./PptxParagraphRow";
import { PptxSvgLayer } from "./PptxSvgLayer";
import { PptxTableLayer } from "./PptxTableLayer";

interface PptxSlideLayersProps {
  slide: PptxSlide;
  /** 本页的渲染项，由底到顶。 */
  items: PptxRenderItem[];
  /** 被选中对象的渲染项 key；选中的文本框不再显示悬停细线。 */
  selectedKeys: ReadonlySet<string>;
  selection: PptxSelection;
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  defaultColor: string;
  /** 换页时用来重建就地编辑节点。 */
  slideKey: number;
  onSelect: (selection: PptxSelection) => void;
  onCommitParagraph: (
    slideIndex: number,
    shapeId: string,
    paragraphId: string,
    segments: ParagraphRunEdit[],
  ) => void;
}

const CSS_JUSTIFY: Record<PptxAnchor, "flex-start" | "center" | "flex-end"> = {
  [PPTX_ANCHOR.TOP]: "flex-start",
  [PPTX_ANCHOR.CENTER]: "center",
  [PPTX_ANCHOR.BOTTOM]: "flex-end",
};

/** 文本框容器。选中框由 `PptxSelectionOverlay` 画；没选中时悬停显示一圈细线，提示这里可以点。 */
const TEXT_BOX_CLASS = "absolute flex flex-col overflow-hidden rounded-sm ring-1 ring-transparent";
const TEXT_BOX_HOVER_CLASS = `${TEXT_BOX_CLASS} hover:ring-line`;

export function PptxSlideLayers({
  slide,
  items,
  selectedKeys,
  selection,
  canvasWidth,
  canvasHeight,
  scale,
  defaultColor,
  slideKey,
  onSelect,
  onCommitParagraph,
}: PptxSlideLayersProps) {
  const selectParagraph = (slideIndex: number, shapeId: string, paragraphId: string) =>
    onSelect({ kind: "paragraph", slideIndex, shapeId, paragraphId });

  return (
    <>
      {buildPaintLayers(items).map((layer, layerIndex) => (
        // 分层只看对象的位置、类型和有没有底色，打字不会让对象换层，层号可以直接当 key。
        <Fragment key={layerIndex}>
          <PptxSvgLayer
            items={layer}
            widthPx={canvasWidth}
            heightPx={canvasHeight}
            scale={scale}
            background={layerIndex === 0 ? slide.background : null}
          />
          <PptxTableLayer
            items={layer}
            scale={scale}
            defaultColor={defaultColor}
            slideIndex={slide.index}
            slideKey={slideKey}
            selection={selection}
            onSelectParagraph={selectParagraph}
            onCommitParagraph={onCommitParagraph}
          />
          <PptxChartLayer items={layer} scale={scale} />
          {layer.map((item) => {
            if (item.kind !== "text") return null;
            const shape = item.shape;
            return (
              <div
                key={item.key}
                className={selectedKeys.has(item.key) ? TEXT_BOX_CLASS : TEXT_BOX_HOVER_CLASS}
                style={{
                  left: item.box.leftPx,
                  top: item.box.topPx,
                  width: item.box.widthPx,
                  height: item.box.heightPx,
                  paddingLeft: shape.textInsets.leftEmu * scale,
                  paddingRight: shape.textInsets.rightEmu * scale,
                  paddingTop: shape.textInsets.topEmu * scale,
                  paddingBottom: shape.textInsets.bottomEmu * scale,
                  justifyContent: CSS_JUSTIFY[shape.anchor],
                  backgroundColor: "transparent",
                }}
              >
                {shape.paragraphs.map((p, pIndex) => (
                  <PptxParagraphRow
                    key={p.id}
                    slideIndex={slide.index}
                    shapeId={shape.shapeId}
                    paragraph={p}
                    isFirst={pIndex === 0}
                    selected={isParagraphSelected(selection, p.id)}
                    scale={scale}
                    defaultColor={defaultColor}
                    slideKey={slideKey}
                    fontScale={shape.autofit?.fontScale ?? 1}
                    lineSpaceReduction={shape.autofit?.lineSpaceReduction ?? 0}
                    wrap={shape.wrap}
                    onSelect={selectParagraph}
                    onCommit={onCommitParagraph}
                  />
                ))}
              </div>
            );
          })}
        </Fragment>
      ))}
    </>
  );
}
