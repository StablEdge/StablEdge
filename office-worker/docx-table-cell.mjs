import { attr, cellTextOf, currentProps, emptyNodeXml, mergeStyle, nodeXml } from "./docx-xml.mjs";
import { maskNested } from "./docx-nested.mjs";
import { rubyRunProps, runMatchesOf } from "./docx-ruby.mjs";
import { withoutRemovedContent } from "./docx-review-scan.mjs";
import { parseParagraphStyle, parseRunStyle } from "./docx-theme.mjs";
import {
  finalRunStyle,
  parseBorderEdge,
  parseBordersBlock,
  parseCellMarginBlock,
  shadingColorOf,
} from "./docx-styles.mjs";

/** 单个单元格：表格样式的条件格式（首行 / 条纹 / 四角）叠加直接格式，结算边框、底纹、边距、列宽。表格与行在 docx-table.mjs。 */

/** 只在文档写了时输出的可选字段（老快照、老宿主不受影响）。 */
export function optional(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== false));
}

function vMergeOf(tcPr) {
  const node = emptyNodeXml(tcPr, "vMerge");
  if (!node) return null;
  return attr(node, "val") === "restart" ? "restart" : "continue";
}

function borderEdgeDto(edge) {
  if (!edge || edge.style === "nil" || edge.style === "none") return null;
  return { color: edge.color ?? null, sizeEighthPt: edge.size ?? null, style: edge.style || "single" };
}

/** 单元格第一个 run 的 rPr；注音 run 取外层的，外层没写时取被注字的（不取注音字的小字号，见 docx-ruby.mjs）。 */
function firstRunStyleXml(cellXml) {
  const run = runMatchesOf(cellXml)[0]?.[0] ?? "";
  const ruby = rubyRunProps(run);
  return ruby ? ruby.outer || ruby.base : currentProps(run, "rPr");
}

export function buildTableCell(cellXml, ids, rowIndex, colIndex, ctx) {
  const { tableStyle, tblBorders, tableCellMargins, look, grid, gridStart, totalRows, totalCols, theme } = ctx;
  const lastRow = totalRows - 1;
  const lastCol = totalCols - 1;
  const borders = {};
  let shd = null;
  let run = mergeStyle(tableStyle?.baseRun);
  let align = tableStyle?.baseAlign;
  let cellMargins = { ...tableCellMargins };

  const applyRegion = (set, atTop, atBottom, atLeft, atRight) => {
    if (!set) return;
    const sides = {
      top: atTop ? set.top : set.insideH,
      bottom: atBottom ? set.bottom : set.insideH,
      left: atLeft ? set.left : set.insideV,
      right: atRight ? set.right : set.insideV,
    };
    for (const [side, edge] of Object.entries(sides)) {
      if (edge !== undefined) borders[side] = edge;
    }
  };

  // applyShd=false 用于行/列条纹：Word 文档若未写 cnfStyle 标记，WPS/Office 不会
  // 自动套用条纹的底纹填充（实测原文件仅有网格线、无蓝白相间），故条纹只取边框、不取填充。
  const applyCond = (type, atTop, atBottom, atLeft, atRight, applyShd = true) => {
    const cond = tableStyle?.conditional?.[type];
    if (!cond) return;
    applyRegion(cond.borders, atTop, atBottom, atLeft, atRight);
    if (applyShd && cond.shd) shd = cond.shd;
    run = mergeStyle(run, cond.run);
    if (cond.align) align = cond.align;
    cellMargins = { ...cellMargins, ...(cond.cellMargins ?? {}) };
  };

  applyRegion(tblBorders, rowIndex === 0, rowIndex === lastRow, colIndex === 0, colIndex === lastCol);

  const bodyRowStart = look.firstRow ? 1 : 0;
  const bodyRowEnd = look.lastRow ? lastRow - 1 : lastRow;
  const bodyColStart = look.firstCol ? 1 : 0;
  const bodyColEnd = look.lastCol ? lastCol - 1 : lastCol;

  if (tableStyle && !look.noVBand && colIndex >= bodyColStart && colIndex <= bodyColEnd) {
    const size = tableStyle.colBandSize || 1;
    const bandNo = Math.floor((colIndex - bodyColStart) / size);
    const start = bodyColStart + bandNo * size;
    const end = Math.min(start + size - 1, bodyColEnd);
    applyCond(
      bandNo % 2 === 0 ? "band1Vert" : "band2Vert",
      rowIndex === bodyRowStart,
      rowIndex === bodyRowEnd,
      colIndex === start,
      colIndex === end,
      false,
    );
  }

  if (tableStyle && !look.noHBand && rowIndex >= bodyRowStart && rowIndex <= bodyRowEnd) {
    const size = tableStyle.rowBandSize || 1;
    const bandNo = Math.floor((rowIndex - bodyRowStart) / size);
    const start = bodyRowStart + bandNo * size;
    const end = Math.min(start + size - 1, bodyRowEnd);
    applyCond(
      bandNo % 2 === 0 ? "band1Horz" : "band2Horz",
      rowIndex === start,
      rowIndex === end,
      colIndex === bodyColStart,
      colIndex === bodyColEnd,
      false,
    );
  }

  if (look.firstCol && colIndex === 0)
    applyCond("firstCol", rowIndex === 0, rowIndex === lastRow, true, true);
  if (look.lastCol && colIndex === lastCol)
    applyCond("lastCol", rowIndex === 0, rowIndex === lastRow, true, true);
  if (look.firstRow && rowIndex === 0)
    applyCond("firstRow", true, true, colIndex === 0, colIndex === lastCol);
  if (look.lastRow && rowIndex === lastRow)
    applyCond("lastRow", true, true, colIndex === 0, colIndex === lastCol);
  if (look.firstRow && look.firstCol && rowIndex === 0 && colIndex === 0)
    applyCond("nwCell", true, true, true, true);
  if (look.firstRow && look.lastCol && rowIndex === 0 && colIndex === lastCol)
    applyCond("neCell", true, true, true, true);
  if (look.lastRow && look.firstCol && rowIndex === lastRow && colIndex === 0)
    applyCond("swCell", true, true, true, true);
  if (look.lastRow && look.lastCol && rowIndex === lastRow && colIndex === lastCol)
    applyCond("seCell", true, true, true, true);

  const tcPr = currentProps(cellXml, "tcPr");
  const tcBordersXml = nodeXml(tcPr, "tcBorders");
  const directBorders = parseBordersBlock(tcBordersXml, theme);
  for (const side of ["top", "left", "bottom", "right"]) {
    if (directBorders[side]) borders[side] = directBorders[side];
  }
  // 对角线边框（斜线表头）：tl2br=左上→右下，tr2bl=右上→左下。
  const diagTlBr = parseBorderEdge(emptyNodeXml(tcBordersXml, "tl2br"), theme);
  const diagTrBl = parseBorderEdge(emptyNodeXml(tcBordersXml, "tr2bl"), theme);
  const directShd = shadingColorOf(emptyNodeXml(tcPr, "shd"), theme);
  if (directShd) shd = directShd;
  cellMargins = { ...cellMargins, ...parseCellMarginBlock(nodeXml(tcPr, "tcMar")) };

  // 单元格段落（cell.paragraphs）继承的表格样式：取直接格式叠加之前的值。
  const paragraphBase = mergeStyle(tableStyle?.baseParagraph, { align });
  const runBase = run;
  const cellPPr = currentProps(cellXml, "pPr");
  const directAlign = attr(emptyNodeXml(cellPPr, "jc"), "val");
  if (directAlign) align = directAlign;
  run = mergeStyle(run, parseRunStyle(firstRunStyleXml(cellXml), theme));

  const resolvedRun = finalRunStyle(run);
  const gridSpan = Number(attr(emptyNodeXml(tcPr, "gridSpan"), "val")) || 1;
  // 列宽优先用 tblGrid/gridCol（始终是 twips，且为 Word 实际列宽，跨列取多列之和）；
  // tcW 仅当 type="dxa"（缺省按 dxa）时作为兜底——type="pct"/"auto" 的值不是 twips，
  // 直接当 twips 会把列压到极窄（如 pct 100% 的表整表只有几百 twips 宽）。
  const tcWNode = emptyNodeXml(tcPr, "tcW");
  const tcWType = attr(tcWNode, "type");
  const tcWVal = Number(attr(tcWNode, "w"));
  const gridSum = (grid ?? [])
    .slice(gridStart ?? colIndex, (gridStart ?? colIndex) + gridSpan)
    .reduce((sum, w) => sum + (w || 0), 0);
  const widthTwips =
    gridSum > 0
      ? gridSum
      : (tcWType === "dxa" || tcWType === "") && tcWVal
        ? tcWVal
        : null;
  const cellParagraph = mergeStyle(
    tableStyle?.baseParagraph,
    parseParagraphStyle(cellPPr, theme),
  );

  const content = ctx.parseCellContent(cellXml, ids, { runBase, paragraphBase });
  return {
    id: ids,
    // 最终版文字：去掉 del / moveFrom 包裹的内容；没有修订时与改动前完全一致。
    // 文本框内容与未选中的 AlternateContent 分支不算（同一内容不读两遍）。
    text: cellTextOf(withoutRemovedContent(maskNested(cellXml))),
    // run 级内容，结构与正文段落一致；段落 id `<单元格 id>-p<n>`（如 tbl0-r1c2-p0），不与正文 p<n> 冲突。
    paragraphs: content.paragraphs,
    // 含嵌套表格时：按文档顺序的全部块（段落同 paragraphs 里的对象，表格 id `<单元格 id>-tbl<k>`）。
    ...(content.blocks ? { blocks: content.blocks } : {}),
    gridSpan,
    style: {
      borderTop: borderEdgeDto(borders.top),
      borderLeft: borderEdgeDto(borders.left),
      borderTl2br: borderEdgeDto(diagTlBr),
      borderTr2bl: borderEdgeDto(diagTrBl),
      borderBottom: borderEdgeDto(borders.bottom),
      borderRight: borderEdgeDto(borders.right),
      shadingColor: shd || null,
      widthTwips,
      bold: resolvedRun.bold,
      color: resolvedRun.color || null,
      fontFamily: resolvedRun.fontFamily,
      sizeHalfPt: resolvedRun.sizeHalfPt,
      align: align || null,
      lineTwips: cellParagraph.lineTwips ?? null,
      lineRule: cellParagraph.lineRule ?? null,
      paddingTopTwips: cellMargins.top ?? null,
      paddingRightTwips: cellMargins.right ?? null,
      paddingBottomTwips: cellMargins.bottom ?? null,
      paddingLeftTwips: cellMargins.left ?? null,
      ...optional({ verticalAlign: attr(emptyNodeXml(tcPr, "vAlign"), "val") || null }),
    },
    ...optional({ vMerge: vMergeOf(tcPr) }),
  };
}
