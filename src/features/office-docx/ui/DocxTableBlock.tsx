import type { ReactNode } from "react";

import type { DocxBlock, DocxTableCell } from "../../../generated/commands";
import { useDocxLayoutSettings } from "../linebreak/layoutSettings";
import { docxLineEngineEnabled } from "../linebreak/paragraphLines";
import { lineHeightValue, twipsToPx, type DocxGridSpec } from "./docxLayout";
import { cellContent, type DocxCellLayout } from "./DocxCellContent";
import { cssFontFamily } from "./docxFontStack";
import { useDocxReviewConfig } from "./review/docxReviewContext";
import { cellLineScriptText, rowHasRevision } from "./review/docxReviewModel";
import {
  cellBorderOverlay,
  cellDiagonals,
  cellInnerWidthPx,
  modernBoxStyle,
} from "./DocxTableCellBox";
import {
  cellBorderPx,
  cellJustifyCss,
  cellVerticalAlignCss,
  rowHeightPx,
  rowIsExact,
  vMergeSpans,
} from "./docxTableCells";
import {
  cellBorderColorOf,
  cellBorderStyle,
  colorValue,
  diagonalStroke,
  fontSizeValue,
  textAlignValue,
  twipsStyle,
} from "./docxRenderStyles";

type DocxTableBlockModel = Extract<DocxBlock, { kind: "table" }>;

/**
 * hRule=exact 的单元格：内层固定高度、超出裁掉，垂直对齐用 flex（y11：居中偏移 = (H − 边框 − 内容)/2）。
 * 里面再套一层普通块，段距按块级折叠（y10），不受 flex 不折叠 margin 影响。
 */
function ExactCellBox({
  cell,
  rowIndex,
  heightPx,
  children,
}: {
  cell: DocxTableCell;
  rowIndex: number;
  heightPx: number | null;
  children: ReactNode;
}) {
  const style = cell.style ?? {};
  const inner =
    (heightPx ?? 0) -
    (rowIndex === 0 ? cellBorderPx(style.borderTop) : 0) -
    cellBorderPx(style.borderBottom) -
    twipsToPx(style.paddingTopTwips ?? 0) -
    twipsToPx(style.paddingBottomTwips ?? 0);
  return (
    <div
      style={{
        height: Math.max(0, inner),
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        justifyContent: cellJustifyCss(cell),
      }}
    >
      <div>{children}</div>
    </div>
  );
}

export function DocxTableBlock({
  block,
  sourceId,
  defaultFontFamily,
  nested = false,
  grid = null,
  cellLayout = false,
}: {
  block: DocxTableBlockModel;
  sourceId: string;
  defaultFontFamily: string | null;
  /** 嵌套表格（单元格 / 文本框里）：行不是分页单元，随外层一起排。 */
  nested?: boolean;
  /** 节的文档网格（单元格段落行高与字符网格）。 */
  grid?: DocxGridSpec | null;
  /**
   * 单元格段落按正文规则排（自算断行 + 行距 / 缩进 / 段距）：页面流里的表格给 true；
   * 文本框里的表格、集中开关关闭时沿用改前的逐 run 渲染。
   */
  cellLayout?: boolean;
}) {
  const review = useDocxReviewConfig();
  const settings = useDocxLayoutSettings();
  // 单元格按正文规则排（引擎开、页面流里）时才用 C1 的表格规则；否则 DOM 与改前逐字一致。
  const modern = cellLayout && docxLineEngineEnabled();
  // 没写 adjustLineHeightInTable：单元格行高不吸附文档网格（y6–y8）；字符网格照旧。
  const cellGrid = grid && !settings.adjustLineHeightInTable ? { ...grid, pitchTwips: null } : grid;
  const keepWords = block.layout !== "fixed";
  const layoutOf = (cell: DocxTableCell): DocxCellLayout | null =>
    modern
      ? { grid: cellGrid, defaultFontFamily, widthPx: cellInnerWidthPx(cell), keepWords }
      : null;
  const spans = modern ? vMergeSpans(block.rows) : null;
  // 块级流式布局（段落 margin 需按 CSS 折叠语义取 max）下用 auto margin 实现表格对齐。
  const marginLeft = block.align === "center" || block.align === "right" ? "auto" : 0;
  const marginRight = block.align === "center" ? "auto" : 0;
  return (
    <table
      data-docx-changed={review.markup && block.formatChange ? "" : undefined}
      style={{
        // 用 separate 而非 collapse：collapse 的竖线在外层 transform: scale() 下会被
        // Chromium 渲染吞掉（横线却保留）。separate + border-spacing:0 渲染稳定。
        borderCollapse: "separate",
        borderSpacing: 0,
        tableLayout: "fixed",
        marginLeft,
        marginRight,
      }}
    >
      <tbody>
        {block.rows.map((row, rowIndex) => {
          const heightPx = modern ? rowHeightPx(row, rowIndex) : null;
          const height = modern
            ? heightPx === null
              ? undefined
              : `${heightPx}px`
            : twipsStyle(row.heightTwips);
          const exact = modern && heightPx !== null && rowIsExact(row);
          return (
            <tr
              key={row.id}
              data-docx-unit={nested ? undefined : `t:${sourceId}:${row.id}`}
              data-docx-changed={review.markup && rowHasRevision(row) ? "" : undefined}
              style={{ height }}
            >
              {row.cells.map((cell, colIndex) => {
                const rowSpan = spans?.[rowIndex]?.[colIndex] ?? 1;
                if (rowSpan === 0) return null;
                const style = cell.style ?? {};
                const fallbackColor = cellBorderColorOf(style);
                const content = cellContent(cell, layoutOf(cell), (table) => (
                  <DocxTableBlock
                    key={table.id}
                    block={table}
                    sourceId={table.id}
                    defaultFontFamily={defaultFontFamily}
                    nested
                    grid={grid}
                    cellLayout={cellLayout}
                  />
                ));
                const clipped = exact && rowSpan === 1;
                return (
                  <td
                    key={cell.id}
                    colSpan={cell.gridSpan ?? undefined}
                    rowSpan={rowSpan > 1 ? rowSpan : undefined}
                    style={{
                      boxSizing: "border-box",
                      position: "relative",
                      width: twipsStyle(style.widthTwips),
                      height,
                      verticalAlign: modern && !clipped ? cellVerticalAlignCss(cell) : "top",
                      backgroundColor: colorValue(style.shadingColor),
                      // 每格只画右、下边框，首行/首列补画上、左，避免 separate 模式下相邻格双线。
                      // 引擎路径由覆盖层画（cellBorderOverlay）。
                      borderTop:
                        rowIndex === 0 && !modern
                          ? cellBorderStyle(style.borderTop, fallbackColor)
                          : undefined,
                      borderBottom: modern
                        ? undefined
                        : cellBorderStyle(style.borderBottom, fallbackColor),
                      borderLeft:
                        colIndex === 0 && !modern
                          ? cellBorderStyle(style.borderLeft, fallbackColor)
                          : undefined,
                      borderRight: modern
                        ? undefined
                        : cellBorderStyle(style.borderRight, fallbackColor),
                      fontWeight: style.bold ? 700 : undefined,
                      color: colorValue(style.color),
                      fontFamily: cssFontFamily(style.fontFamily),
                      fontSize: fontSizeValue(style.sizeHalfPt),
                      textAlign: style.align ? textAlignValue(style.align) : undefined,
                      lineHeight: lineHeightValue(
                        style.lineTwips,
                        style.lineRule,
                        style.fontFamily ?? defaultFontFamily,
                        style.sizeHalfPt,
                        cellLineScriptText(cell, review.layoutView),
                      ),
                      whiteSpace: "pre-wrap",
                      // 上下内边距用文档真实值（通常为 0），靠行高自带的行距提供顶部留白，
                      // 与 Word/WPS 一致；不再写死 em 值人为撑高行。
                      paddingTop: twipsToPx(style.paddingTopTwips ?? 0),
                      paddingRight: twipsStyle(style.paddingRightTwips),
                      paddingBottom: twipsToPx(style.paddingBottomTwips ?? 0),
                      paddingLeft: twipsStyle(style.paddingLeftTwips),
                      // 引擎路径：行宽按「单元格宽 − 左右边距」算（没写的边距是 0，不落到浏览器 td 缺省内边距），
                      // 上下边框按文档线宽计入内边距。
                      ...(modern ? modernBoxStyle(cell, rowIndex === 0) : null),
                    }}
                  >
                    {modern ? cellBorderOverlay(cell, rowIndex === 0, colIndex === 0) : null}
                    {cellDiagonals(
                      diagonalStroke(style.borderTl2Br, fallbackColor),
                      diagonalStroke(style.borderTr2Bl, fallbackColor),
                    )}
                    {clipped ? (
                      <ExactCellBox cell={cell} rowIndex={rowIndex} heightPx={heightPx}>
                        {content}
                      </ExactCellBox>
                    ) : (
                      content
                    )}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
