import type { ReactNode } from "react";

import type { DocxTableCell } from "../../../generated/commands";
import { twipsToPx } from "./docxLayout";
import { cellBorderOverlayCss, cellBorderPx } from "./docxTableCells";
import { cellBorderColorOf } from "./docxRenderStyles";

/** 单元格盒上的小部件：对角线、引擎路径的边框覆盖层、内边距与内宽。表格与行在 DocxTableBlock。 */

/**
 * 单元格内对角线（左上→右下 / 右上→左下）。用 SVG 覆盖整个单元格盒绘制。
 * 单元格级的小部件写成普通函数而不是组件：大表格里每格少一层 fiber，DOM 不变。
 */
export function cellDiagonals(
  tl2br: { color: string; widthPx: number } | null,
  tr2bl: { color: string; widthPx: number } | null,
): ReactNode {
  if (!tl2br && !tr2bl) return null;
  return (
    <svg
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
      }}
      preserveAspectRatio="none"
      aria-hidden
    >
      {tl2br && (
        <line x1="0" y1="0" x2="100%" y2="100%" stroke={tl2br.color} strokeWidth={tl2br.widthPx} />
      )}
      {tr2bl && (
        <line x1="100%" y1="0" x2="0" y2="100%" stroke={tr2bl.color} strokeWidth={tr2bl.widthPx} />
      )}
    </svg>
  );
}

/** 引擎路径的单元格边框：只画线、不占位（占位由内边距按文档线宽给出）。首行画上边、首列画左边。 */
export function cellBorderOverlay(
  cell: DocxTableCell,
  first: boolean,
  firstColumn: boolean,
): ReactNode {
  const style = cell.style ?? {};
  const fallback = cellBorderColorOf(style);
  const top = first ? cellBorderOverlayCss(style.borderTop, fallback) : undefined;
  const left = firstColumn ? cellBorderOverlayCss(style.borderLeft, fallback) : undefined;
  const right = cellBorderOverlayCss(style.borderRight, fallback);
  const bottom = cellBorderOverlayCss(style.borderBottom, fallback);
  if (!top && !left && !right && !bottom) return null;
  return (
    <div
      aria-hidden
      data-docx-cell-border=""
      style={{
        position: "absolute",
        inset: 0,
        boxSizing: "border-box",
        pointerEvents: "none",
        borderTop: top,
        borderLeft: left,
        borderRight: right,
        borderBottom: bottom,
      }}
    />
  );
}

/** 引擎路径 td 的边框与内边距：边框按文档线宽计入上下内边距（y9），CSS 边框不占位。 */
export function modernBoxStyle(cell: DocxTableCell, first: boolean) {
  const style = cell.style ?? {};
  return {
    paddingTop: twipsToPx(style.paddingTopTwips ?? 0) + (first ? cellBorderPx(style.borderTop) : 0),
    paddingBottom: twipsToPx(style.paddingBottomTwips ?? 0) + cellBorderPx(style.borderBottom),
    paddingLeft: twipsToPx(style.paddingLeftTwips ?? 0),
    paddingRight: twipsToPx(style.paddingRightTwips ?? 0),
  };
}

/** 单元格内宽（px）：单元格宽 − 左右边距；没有列宽时未知。 */
export function cellInnerWidthPx(cell: DocxTableCell): number | null {
  const style = cell.style;
  if (!style?.widthTwips) return null;
  const width = style.widthTwips - (style.paddingLeftTwips ?? 0) - (style.paddingRightTwips ?? 0);
  return width > 0 ? twipsToPx(width) : null;
}
