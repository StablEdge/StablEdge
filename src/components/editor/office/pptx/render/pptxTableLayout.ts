/**
 * 表格单元格布局（纯函数，无 React）。
 *
 * 由列宽/行高前缀和定位每个 origin 单元格的矩形（相对表格左上，单位 EMU），
 * 并按 gridSpan/rowSpan 合并跨格尺寸；hMerge/vMerge 续格不产出（被 origin 覆盖）。
 * 渲染层只需乘 scale 并叠加表格盒偏移，避免在 React 层重复算几何（DRY）。
 */
import type { CSSProperties } from "react";
import type { LineStyle } from "../../../../../features/office-editor/shared/drawingml/types";
import { PPTX_ANCHOR, TABLE_DEFAULT_BORDER_WIDTH_EMU, type PptxAnchor } from "../constants";
import { colorToCss } from "../model/pptxOoxmlStyle";
import { DEFAULT_CELL_BORDER, type PptxTableCell, type PptxTableShape } from "../model/pptxTable";

export interface TableCellRect {
  rowIndex: number;
  colIndex: number;
  leftEmu: number;
  topEmu: number;
  widthEmu: number;
  heightEmu: number;
}

export interface TableCellLayout {
  cell: PptxTableCell;
  rect: TableCellRect;
}

/** 前缀和：prefix[i] = sum(values[0..i-1])，长度 = values.length + 1。 */
function prefixSums(values: number[]): number[] {
  const out: number[] = [0];
  for (let i = 0; i < values.length; i += 1) out.push(out[i] + values[i]);
  return out;
}

/** 跨 [start, start+span) 段的尺寸合计（span 越界按可用列/行截断）。 */
function spanExtent(prefix: number[], start: number, span: number): number {
  const end = Math.min(prefix.length - 1, start + Math.max(1, span));
  return prefix[end] - prefix[start];
}

/** 产出表格内所有可见（非合并续格）单元格的相对矩形。 */
export function layoutTableCells(table: PptxTableShape): TableCellLayout[] {
  const colX = prefixSums(table.colWidthsEmu);
  const rowY = prefixSums(table.rowHeightsEmu);
  const out: TableCellLayout[] = [];
  for (let r = 0; r < table.rows.length; r += 1) {
    const row = table.rows[r];
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c];
      if (cell.merged) continue;
      if (c >= table.colWidthsEmu.length || r >= table.rowHeightsEmu.length) continue;
      out.push({
        cell,
        rect: {
          rowIndex: r,
          colIndex: c,
          leftEmu: colX[c],
          topEmu: rowY[r],
          widthEmu: spanExtent(colX, c, cell.colSpan),
          heightEmu: spanExtent(rowY, r, cell.rowSpan),
        },
      });
    }
  }
  return out;
}

const CSS_JUSTIFY: Record<PptxAnchor, "flex-start" | "center" | "flex-end"> = {
  [PPTX_ANCHOR.TOP]: "flex-start",
  [PPTX_ANCHOR.CENTER]: "center",
  [PPTX_ANCHOR.BOTTOM]: "flex-end",
};

/** 某边无显式边框时退中性网格线（待 tableStyle 落地后替换）。 */
function borderCss(border: LineStyle | null, scale: number): string {
  const b = border ?? DEFAULT_CELL_BORDER;
  const widthPx = Math.max(0, (b.widthEmu ?? TABLE_DEFAULT_BORDER_WIDTH_EMU) * scale);
  const lineStyle = b.dash ? "dashed" : "solid";
  return `${widthPx}px ${lineStyle} ${colorToCss(b.color) ?? "transparent"}`;
}

/**
 * 单元格盒样式（绝对定位 + 填充/边框/内边距/垂直锚定）。
 * React 层与预览 HTML 共用同一计算（DRY），避免两处各算几何与边框。
 */
export function cellBoxStyle({ cell, rect }: TableCellLayout, scale: number): CSSProperties {
  return {
    position: "absolute",
    left: rect.leftEmu * scale,
    top: rect.topEmu * scale,
    width: rect.widthEmu * scale,
    height: rect.heightEmu * scale,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    justifyContent: CSS_JUSTIFY[cell.anchor],
    backgroundColor: colorToCss(cell.fillColor),
    borderLeft: borderCss(cell.borders.left, scale),
    borderRight: borderCss(cell.borders.right, scale),
    borderTop: borderCss(cell.borders.top, scale),
    borderBottom: borderCss(cell.borders.bottom, scale),
    paddingLeft: cell.insets.leftEmu * scale,
    paddingRight: cell.insets.rightEmu * scale,
    paddingTop: cell.insets.topEmu * scale,
    paddingBottom: cell.insets.bottomEmu * scale,
  };
}
