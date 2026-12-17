import { attr, boolProp, currentProps, emptyNodeXml, nodeXml } from "./docx-xml.mjs";
import { scanBlocks, scanChildren } from "./docx-nested.mjs";
import { parseNumbering } from "./docx-numbering.mjs";
import { parseParagraph } from "./docx-paragraph.mjs";
import { reviewCell, reviewRow, reviewTable } from "./docx-review-table.mjs";
import { parseBordersBlock, parseCellMarginBlock } from "./docx-styles.mjs";
import { buildTableCell, optional } from "./docx-table-cell.mjs";
import { parseTableFloat } from "./docx-table-float.mjs";

/**
 * 没写 tblStyle（或引用的样式不存在）的表格：WPS 不读默认表格样式的 tblCellMar，左右边距按 108 twips、上下 0
 * （y1–y4：默认表格样式写 0 / 108 / 300 三档时都是 108；样式表里没有表格样式时是 0）。
 */
const IMPLICIT_CELL_MARGINS = { top: 0, left: 108, bottom: 0, right: 108 };

function rowProps(trPr) {
  const trHeight = emptyNodeXml(trPr, "trHeight");
  const rule = attr(trHeight, "hRule");
  return {
    heightTwips: Number(attr(trHeight, "val")) || null,
    ...optional({
      // 缺省 atLeast；exact = 固定行高（内容裁掉），auto = 忽略行高（y11）。
      heightRule: rule === "exact" || rule === "auto" ? rule : null,
      header: boolProp(trPr, "tblHeader") ?? null,
      cantSplit: boolProp(trPr, "cantSplit") ?? null,
    }),
  };
}

function parseTblLook(tblPr) {
  const look = emptyNodeXml(tblPr, "tblLook");
  const flag = (name) => attr(look, name) === "1";
  return {
    firstRow: flag("firstRow"),
    lastRow: flag("lastRow"),
    firstCol: flag("firstColumn"),
    lastCol: flag("lastColumn"),
    noHBand: flag("noHBand"),
    noVBand: flag("noVBand"),
  };
}

/**
 * 单元格内容解析器：段落与正文同一个 parseParagraph。编号计数器与正文分开（opts.cellNumberingCounters），
 * 单元格里的编号段不影响正文编号（与改动前一致）。成对扫描：嵌套表格里的段落不算本格段落，
 * 嵌套表格本身递归解析（不登记批注修订，与文本框内容一致），只在有嵌套表格时输出 blocks。
 */
function cellContentParser(blockId, styles, theme, opts) {
  const counters = opts.cellNumberingCounters ?? new Map();
  const numbering = opts.numbering ?? parseNumbering("");
  return (cellXml, cellAbs, cellId, bases) => {
    const blocks = [];
    const paragraphs = [];
    let tableIndex = 0;
    for (const block of scanBlocks(cellXml)) {
      if (block.tag === "tbl") {
        const nestedOpts = { ...opts, idPrefix: `${cellId}-`, absStart: cellAbs + block.index, review: null };
        blocks.push(parseTable(block.xml, tableIndex++, styles, theme, nestedOpts));
        continue;
      }
      const paragraph = parseParagraph(block.xml, paragraphs.length, styles, theme, numbering, counters, {
        ...bases,
        id: `${cellId}-p${paragraphs.length}`,
        blockId,
        absStart: cellAbs + block.index,
        review: opts.review,
        nested: opts.nested,
      });
      paragraphs.push(paragraph);
      blocks.push(paragraph);
    }
    return { paragraphs, blocks: tableIndex > 0 ? blocks : null };
  };
}

/**
 * opts（都可省）：absStart 表格在 document.xml 里的偏移、review 批注修订上下文、numbering 编号定义、
 * cellNumberingCounters 单元格段落的编号计数器、idPrefix 嵌套表格的 id 前缀（如 `tbl0-r0c1-`）、
 * nested 嵌套内容解析器（单元格段落里的文本框，见 docx-blocks.mjs）。行 / 单元格按成对扫描。
 */
export function parseTable(tblXml, tableIndex, styles, theme, opts = {}) {
  const blockId = `${opts.idPrefix ?? ""}tbl${tableIndex}`;
  const absStart = opts.absStart ?? 0;
  const review = opts.review ?? null;
  const parseCell = cellContentParser(blockId, styles, theme, opts);
  const tableReview = reviewTable(tblXml, { blockId, absStart }, review);
  const tblPr = currentProps(tblXml, "tblPr");
  const styleId = attr(emptyNodeXml(tblPr, "tblStyle"), "val");
  const tableStyle = styleId ? styles.resolveTable(styleId) : null;
  const styled = Boolean(styleId && styles.hasTableStyle?.(styleId));
  const tblBorders = { ...(tableStyle?.tblBorders ?? {}), ...parseBordersBlock(nodeXml(tblPr, "tblBorders"), theme) };
  const tableCellMargins = {
    ...(!styled && styles.defaultTableStyleId ? IMPLICIT_CELL_MARGINS : {}),
    ...(tableStyle?.cellMargins ?? {}),
    ...parseCellMarginBlock(nodeXml(tblPr, "tblCellMar")),
  };
  const look = parseTblLook(tblPr);
  const grid = [...nodeXml(tblXml, "tblGrid").matchAll(/<w:gridCol\b[^>]*\/>/g)].map(
    (g) => Number(attr(g[0], "w")) || null,
  );
  const rows = scanChildren(tblXml, "tr");
  const totalRows = rows.length;
  const totalCols = Math.max(grid.length, ...rows.map((r) => scanChildren(r.xml, "tc").length), 1);
  return {
    kind: "table",
    id: blockId,
    align: attr(emptyNodeXml(tblPr, "jc"), "val") || null,
    // tblLayout fixed：列宽固定，放不下的长词逐字断开；缺省自动调整，长词撑宽列、不断开（y5）。
    ...optional({ layout: attr(emptyNodeXml(tblPr, "tblLayout"), "type") || null }),
    // tblpPr：浮动表格的定位（版面层按页面 / 版心定位绕排，见 docxPaginationFloat）。
    ...optional({ floating: parseTableFloat(tblPr) }),
    rows: rows.map((row, rowIndex) => {
      let gridStart = 0; // 当前单元格在网格中的起始列（按前序单元格的 gridSpan 累加）。
      const rowId = `${blockId}-r${rowIndex}`;
      const rowAbs = absStart + row.index;
      const rowReview = reviewRow(row.xml, { blockId, rowId, absStart: rowAbs }, review);
      return {
        id: rowId,
        ...rowProps(currentProps(row.xml, "trPr")),
        cells: scanChildren(row.xml, "tc").map((cell, colIndex) => {
          const cellId = `${blockId}-r${rowIndex}c${colIndex}`;
          const cellAbs = rowAbs + cell.index;
          const cellReview = reviewCell(cell.xml, { blockId, rowId, cellId, absStart: cellAbs }, review);
          const built = buildTableCell(cell.xml, cellId, rowIndex, colIndex, {
            tableStyle,
            tblBorders,
            tableCellMargins,
            look,
            grid,
            gridStart,
            totalRows,
            totalCols,
            theme,
            parseCellContent: (xml, id, bases) => parseCell(xml, cellAbs, id, bases),
          });
          gridStart += built.gridSpan || 1;
          return { ...built, ...cellReview };
        }),
        ...rowReview,
      };
    }),
    ...tableReview,
  };
}
