/**
 * 表格渲染层（v1：单元格文字就地编辑）。
 *
 * 复用 layoutTableCells 的几何与 cellBoxStyle 的盒样式（DRY），单元格文本走与文本框
 * 一致的 PptxParagraphRow（contentEditable + onCommit + 选区）。单元格级样式/对齐写回
 * 推后期：此处仅承载文字编辑与选区高亮。
 */
import type { CSSProperties } from "react";
import { DEFAULT_TEXT_HEX } from "../constants";
import { isParagraphSelected, type PptxSelection } from "../editing/pptxSelection";
import { cellBoxStyle, layoutTableCells } from "../render/pptxTableLayout";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";
import { PptxParagraphRow, type ParagraphRunEdit } from "./PptxParagraphRow";

interface PptxTableLayerProps {
  items: PptxRenderItem[];
  scale: number;
  defaultColor: string;
  slideIndex: number;
  slideKey: number;
  selection: PptxSelection;
  onSelectParagraph: (slideIndex: number, shapeId: string, paragraphId: string) => void;
  onCommitParagraph: (
    slideIndex: number,
    shapeId: string,
    paragraphId: string,
    segments: ParagraphRunEdit[],
  ) => void;
}

function tableFrameStyle(box: ShapeBox): CSSProperties {
  return {
    position: "absolute",
    left: box.leftPx,
    top: box.topPx,
    width: box.widthPx,
    height: box.heightPx,
  };
}

/** PPTX 表格层（单元格可编辑）；放在 SVG 背景与文本框之间。 */
export function PptxTableLayer({
  items,
  scale,
  defaultColor,
  slideIndex,
  slideKey,
  selection,
  onSelectParagraph,
  onCommitParagraph,
}: PptxTableLayerProps) {
  return (
    <>
      {items.map((item) => {
        if (item.kind !== "table") return null;
        const { table } = item;
        return (
          <div key={item.key} style={tableFrameStyle(item.box)}>
            {layoutTableCells(table).map(({ cell, rect }) => (
              <div key={cell.id} style={cellBoxStyle({ cell, rect }, scale)}>
                {cell.paragraphs.map((p, index) => (
                  <PptxParagraphRow
                    key={p.id}
                    slideIndex={slideIndex}
                    shapeId={table.shapeId}
                    paragraph={p}
                    isFirst={index === 0}
                    selected={isParagraphSelected(selection, p.id)}
                    scale={scale}
                    defaultColor={defaultColor || DEFAULT_TEXT_HEX}
                    slideKey={slideKey}
                    fontScale={1}
                    lineSpaceReduction={0}
                    wrap="square"
                    onSelect={onSelectParagraph}
                    onCommit={onCommitParagraph}
                  />
                ))}
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}
