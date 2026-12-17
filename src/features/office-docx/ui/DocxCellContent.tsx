import type { ReactNode } from "react";

import type { DocxBlock, DocxTableCell } from "../../../generated/commands";
import { anchorCellPosition } from "./docxAnchorGeometry";
import type { DocxGridSpec } from "./docxLayout";
import { DocxAnchorArtwork } from "./DocxAnchorArt";
import { anchorHasArtwork } from "./docxAnchorArtKind";
import { DocxAnchorFrame } from "./DocxAnchors";
import { emptyParagraphBalloonAnchors } from "./docxBalloonAnchor";
import { renderTextWithTabs } from "./docxEditableText";
import { paragraphSpaceEdges } from "./docxFontStack";
import { paragraphHasVisibleImages } from "./docxImageContext";
import { DocxParagraphBlock } from "./DocxParagraphBlock";
import { paragraphMark } from "./DocxParagraphMark";
import { textAlignValue } from "./docxRenderStyles";
import { DocxRunSpan } from "./DocxRunSpan";
import { useDocxReviewConfig } from "./review/docxReviewContext";
import {
  paragraphChangedAttr,
  paragraphHasVisibleText,
  type DocxParagraphModel,
} from "./review/docxReviewModel";

type DocxTableModel = Extract<DocxBlock, { kind: "table" }>;

function isParagraph(block: DocxBlock): block is DocxParagraphModel {
  return block.kind === "paragraph";
}

/** 单元格段落按正文规则排版所需的上下文（DocxTableBlock 在页面流里给出；文本框里的表格不给）。 */
export interface DocxCellLayout {
  grid: DocxGridSpec | null;
  defaultFontFamily: string | null;
  /** 单元格内宽（px，未缩放）= 单元格宽 − 左右边距；未知时 null（引擎退回浏览器断行）。 */
  widthPx: number | null;
  /** 自动调整列宽的表格：长词整词不断（y5）；固定列宽逐字断开。 */
  keepWords: boolean;
}

/** 嵌套表格的渲染（由 DocxTableBlock 注入，避免两个模块互相 import）。 */
type RenderTable = (table: DocxTableModel) => ReactNode;

const noop = () => {};

function CellAnchors({
  block,
  renderTable,
}: {
  block: DocxParagraphModel;
  renderTable: RenderTable;
}) {
  return (
    <>
      {(block.anchors ?? []).map((anchor) => (
        <DocxAnchorFrame key={anchor.id} anchor={anchor} {...anchorCellPosition(anchor)}>
          {anchorHasArtwork(anchor) ? (
            <DocxAnchorArtwork anchor={anchor} />
          ) : (
            // 文本框内容不按单元格规则排（与正文文本框一致，逐段退回）。
            cellBlocks(anchor.blocks ?? [], renderTable, null)
          )}
        </DocxAnchorFrame>
      ))}
    </>
  );
}

/** 改前的单元格段落：逐段逐 run，不读段落行距 / 缩进 / 段距（集中开关关闭、文本框里的表格）。 */
function LegacyCellParagraph({
  block,
  renderTable,
}: {
  block: DocxParagraphModel;
  renderTable: RenderTable;
}) {
  const review = useDocxReviewConfig();
  const anchors = block.anchors ?? [];
  const edges = paragraphSpaceEdges(block.runs, review.layoutView);
  const visible =
    paragraphHasVisibleText(block.runs, review.layoutView) ||
    paragraphHasVisibleImages(block.runs, review.layoutView);
  return (
    <div
      data-docx-para-id={block.id}
      data-docx-changed={review.markup ? paragraphChangedAttr(block) : undefined}
      style={{
        textAlign: block.style.align ? textAlignValue(block.style.align) : undefined,
        // 有文本框时作为定位参照（Word layoutInCell：相对单元格里的锚定段落）。
        position: anchors.length ? "relative" : undefined,
      }}
    >
      {visible ? null : emptyParagraphBalloonAnchors(block.runs, review)}
      {visible
        ? block.runs.map((run) => (
            <DocxRunSpan key={run.id} run={run} spaceEdges={edges?.get(run.id)} />
          ))
        : "\u00a0"}
      {paragraphMark(block, review)}
      <CellAnchors block={block} renderTable={renderTable} />
    </div>
  );
}

/**
 * 单元格里的块序列。写成普通函数而不是组件：大表格里每格少一层 fiber，DOM 不变。
 */
function cellBlocks(
  blocks: DocxBlock[],
  renderTable: RenderTable,
  layout: DocxCellLayout | null,
): ReactNode[] {
  return blocks.map((block) => {
    if (!isParagraph(block)) return renderTable(block);
    if (!layout) {
      return <LegacyCellParagraph key={block.id} block={block} renderTable={renderTable} />;
    }
    const anchors = block.anchors?.length ? (
      <CellAnchors block={block} renderTable={renderTable} />
    ) : null;
    return (
      <DocxParagraphBlock
        key={`${block.id}-${block.text}`}
        block={block}
        editable={false}
        defaultFontFamily={layout.defaultFontFamily}
        grid={layout.grid}
        containerWidthPx={layout.widthPx}
        cell
        cellAnchors={anchors}
        keepWords={layout.keepWords}
        onEditStart={noop}
        onEditEnd={noop}
        onParagraphChange={noop}
        blockIndex={0}
      />
    );
  });
}

/**
 * 单元格内容：有 cell.paragraphs 时逐段渲染（字符样式、修订、批注锚点与正文一致），没有时回退到 cell.text。
 * 含嵌套表格时按 cell.blocks 的文档顺序渲染段落与表格。
 * layout 有值时段落复用正文的 DocxParagraphBlock（自算断行按单元格内宽，行距 / 缩进 / 段距 / 编号前缀生效）；
 * 没有时（集中开关关闭、文本框里的表格）沿用改前口径：不读段落行距与段距。
 * 写成普通函数而不是组件：大表格里每格少一层 fiber，DOM 不变。
 */
export function cellContent(
  cell: DocxTableCell,
  layout: DocxCellLayout | null,
  renderTable: RenderTable,
): ReactNode {
  const blocks = cell.blocks ?? (cell.paragraphs ?? []).filter(isParagraph);
  if (blocks.length === 0) return cell.text ? renderTextWithTabs(cell.text) : "\u00a0";
  const nodes = cellBlocks(blocks, renderTable, layout);
  // 单段单元格不包数组：数组子节点会多一层 Fragment fiber。
  return nodes.length === 1 ? nodes[0] : nodes;
}
