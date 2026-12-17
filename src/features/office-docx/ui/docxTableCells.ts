import type { CSSProperties } from "react";

import type { DocxBlock, DocxCellBorder, DocxTableCell } from "../../../generated/commands";
import { CSS_PX_PER_INCH } from "../constants";
import { twipsToPx } from "./docxLayout";

type DocxTableBlockModel = Extract<DocxBlock, { kind: "table" }>;
type DocxTableRowModel = DocxTableBlockModel["rows"][number];

function drawn(border: DocxCellBorder | null | undefined): border is DocxCellBorder {
  return Boolean(border?.sizeEighthPt) && border?.style !== "nil" && border?.style !== "none";
}

/**
 * 边框在版面里占的高度（px）= 文档线宽 sz/8 磅，不取整（y9：行距 = 内容 + 下边框 0.5 / 1.5 / 3pt）。
 * 浏览器会把细于 1 设备像素的 CSS 边框画成 1px、1pt 边框取整成 1px，所以引擎路径不用 CSS 边框占位，
 * 改成内边距占位 + 覆盖层画线（见 cellBorderOverlay）。
 */
export function cellBorderPx(border: DocxCellBorder | null | undefined): number {
  return drawn(border) ? ((border.sizeEighthPt! / 8) * CSS_PX_PER_INCH) / 72 : 0;
}

/**
 * 覆盖层上的一条边框（只画、不占位）：没有颜色（auto 且文档没有主题色）时用文字色，
 * WPS 照样画并计入行高（y1–y9 的样例没有 theme1.xml）。
 */
export function cellBorderOverlayCss(
  border: DocxCellBorder | null | undefined,
  fallbackColor: string | null,
): string | undefined {
  if (!drawn(border)) return undefined;
  const color = border.color ?? fallbackColor;
  const widthPt = Math.max(0.75, border.sizeEighthPt! / 8);
  return `${widthPt}pt solid ${color ? `#${color}` : "currentColor"}`;
}

/**
 * 纵向合并（w:vMerge）落到 HTML rowSpan：每个单元格在本片段里的 rowSpan；0 = 被上方合并格覆盖、不渲染。
 * 合并的头格是 restart，或片段里上方没有头格的 continue（跨页续片的首行）；头格覆盖其下同一网格列的连续 continue。
 */
export function vMergeSpans(rows: readonly DocxTableRowModel[]): number[][] {
  const columns = rows.map((row) => {
    let col = 0;
    return row.cells.map((cell) => {
      const start = col;
      col += cell.gridSpan ?? 1;
      return start;
    });
  });
  const cellAt = (r: number, col: number): number =>
    columns[r]?.findIndex((start) => start === col) ?? -1;
  const spans = rows.map((row) => row.cells.map(() => 1));
  rows.forEach((row, r) => {
    row.cells.forEach((cell, c) => {
      if (spans[r]![c] === 0 || !cell.vMerge) return;
      const col = columns[r]![c]!;
      let span = 1;
      for (let next = r + 1; next < rows.length; next += 1) {
        const below = cellAt(next, col);
        if (below < 0 || rows[next]!.cells[below]!.vMerge !== "continue") break;
        spans[next]![below] = 0;
        span += 1;
      }
      spans[r]![c] = span;
    });
  });
  return spans;
}

/** w:vAlign → td 的 vertical-align（atLeast / 自动行高）。 */
export function cellVerticalAlignCss(cell: DocxTableCell): CSSProperties["verticalAlign"] {
  const value = cell.style?.verticalAlign;
  if (value === "center") return "middle";
  if (value === "bottom") return "bottom";
  return "top";
}

/** w:vAlign → exact 行内层 flex 容器的 justify-content（内容超高时顶端对齐、超出部分裁掉）。 */
export function cellJustifyCss(cell: DocxTableCell): CSSProperties["justifyContent"] {
  const value = cell.style?.verticalAlign;
  if (value === "center") return "safe center";
  if (value === "bottom") return "safe flex-end";
  return "flex-start";
}

/**
 * 行高（px）：w:trHeight 含本行下边框（y9 / y11：行距 = 内容 + 下边框），首行的上边框另加在上面；
 * hRule=auto 忽略行高。返回 null = 不限高。
 */
export function rowHeightPx(row: DocxTableRowModel, rowIndex: number): number | null {
  if (!row.heightTwips || row.heightRule === "auto") return null;
  return twipsToPx(row.heightTwips) + (rowIndex > 0 ? 0 : rowTopBorderPx(row));
}

/** 行作为片段首行时多出的上边框高度（px）：引擎路径把上边框计入首行的上内边距。 */
export function rowTopBorderPx(row: DocxTableRowModel): number {
  let top = 0;
  for (const cell of row.cells) top = Math.max(top, cellBorderPx(cell.style?.borderTop));
  return top;
}

/** hRule=exact：固定行高、内容裁掉（y11）。 */
export function rowIsExact(row: DocxTableRowModel): boolean {
  return Boolean(row.heightTwips) && row.heightRule === "exact";
}
