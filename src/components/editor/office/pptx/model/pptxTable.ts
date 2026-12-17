/**
 * 表格解析：p:graphicFrame[a:graphicData=table] → a:tbl 结构化模型（纯解析，无 React）。
 *
 * 复用既有内核（DRY）：单元格文本走 parseParagraph（同 a:pPr/a:defRPr 内核），
 * 颜色走 colorStyleFromContainer，边框走 parseLineStyle，组内位置走组变换。
 * 本期 render-only：吃显式 tcPr 填充/边框，无边框时退中性网格线；tableStyle 主题
 * 化（firstRow/bandRow 衍生样式）推后期。
 */
import type {
  ColorRGBA,
  LineStyle,
} from "../../../../../features/office-editor/shared/drawingml/types";
import {
  PPTX_ANCHOR,
  TABLE_DEFAULT_BORDER_HEX,
  TABLE_DEFAULT_BORDER_WIDTH_EMU,
  TABLE_GRAPHIC_DATA_URI,
  type PptxAnchor,
} from "../constants";
import {
  colorStyleFromContainer,
  directChildByTag,
  firstByTag,
  intAttr,
  parseLineStyle,
  DEFAULT_TEXT_INSETS,
  type PptxTextInsets,
} from "./pptxOoxmlStyle";
import { applyGroupTransform, resolveGroupTransform } from "./pptxGroupTransform";
import { parseParagraph, type PptxParagraph } from "./pptxParagraph";
import type { PptxTheme } from "./pptxTheme";
import { treeOrderOf, type PptxTreeOrdered } from "./pptxXmlTree";

/** 单元格四边边框（null=该边无边框，由渲染层决定是否退网格线兜底）。 */
export interface PptxCellBorders {
  left: LineStyle | null;
  right: LineStyle | null;
  top: LineStyle | null;
  bottom: LineStyle | null;
}

export interface PptxTableCell {
  id: string;
  /** 横向跨列数（gridSpan，origin 单元格 ≥1）。 */
  colSpan: number;
  /** 纵向跨行数（rowSpan，origin 单元格 ≥1）。 */
  rowSpan: number;
  /** hMerge/vMerge 续格：被合并覆盖，渲染层跳过。 */
  merged: boolean;
  fillColor: ColorRGBA | null;
  borders: PptxCellBorders;
  insets: PptxTextInsets;
  anchor: PptxAnchor;
  paragraphs: PptxParagraph[];
}

export interface PptxTableShape extends PptxTreeOrdered {
  shapeId: string;
  name: string;
  xEmu: number | null;
  yEmu: number | null;
  cxEmu: number | null;
  cyEmu: number | null;
  colWidthsEmu: number[];
  rowHeightsEmu: number[];
  /** 行优先二维网格；含 hMerge/vMerge 续格（merged=true）以保持列位对齐。 */
  rows: PptxTableCell[][];
}

/** 单元格无显式边框时的中性网格线（待 tableStyle 落地后由真实样式取代）。 */
export const DEFAULT_CELL_BORDER: LineStyle = {
  color: { hex: TABLE_DEFAULT_BORDER_HEX, alpha: 1 },
  widthEmu: TABLE_DEFAULT_BORDER_WIDTH_EMU,
  dash: null,
  cap: null,
};

function normalizeAnchor(raw: string | null): PptxAnchor {
  return raw === PPTX_ANCHOR.CENTER || raw === PPTX_ANCHOR.BOTTOM ? raw : PPTX_ANCHOR.TOP;
}

/** 仅取直接子节点（a:tr / a:tc 不应被嵌套表格的同名后代污染顺序）。 */
function directChildrenByTag(parent: Element, tag: string): Element[] {
  const local = tag.includes(":") ? tag.slice(tag.indexOf(":") + 1) : tag;
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (child.tagName === tag || child.localName === local) out.push(child);
  }
  return out;
}

function parseCellInsets(tcPr: Element | null): PptxTextInsets {
  return {
    leftEmu: intAttr(tcPr, "marL") ?? DEFAULT_TEXT_INSETS.leftEmu,
    rightEmu: intAttr(tcPr, "marR") ?? DEFAULT_TEXT_INSETS.rightEmu,
    topEmu: intAttr(tcPr, "marT") ?? DEFAULT_TEXT_INSETS.topEmu,
    bottomEmu: intAttr(tcPr, "marB") ?? DEFAULT_TEXT_INSETS.bottomEmu,
  };
}

function parseCellBorders(tcPr: Element | null, theme: PptxTheme): PptxCellBorders {
  return {
    left: parseLineStyle(directChildByTag(tcPr, "a:lnL"), theme),
    right: parseLineStyle(directChildByTag(tcPr, "a:lnR"), theme),
    top: parseLineStyle(directChildByTag(tcPr, "a:lnT"), theme),
    bottom: parseLineStyle(directChildByTag(tcPr, "a:lnB"), theme),
  };
}

function parseCell(tc: Element, idPrefix: string, theme: PptxTheme): PptxTableCell {
  const tcPr = directChildByTag(tc, "a:tcPr");
  const txBody = firstByTag(tc, "a:txBody");
  const paragraphs: PptxParagraph[] = [];
  if (txBody) {
    const pNodes = txBody.getElementsByTagName("a:p");
    for (let i = 0; i < pNodes.length; i += 1) {
      const p = pNodes.item(i);
      // 单元格无占位符继承上下文：shapeDefaults=null，inheritFor 恒返回 null；
      // 字号/字体/颜色由 a:pPr/a:defRPr + run rPr 决定（同文本框内核）。
      if (p) paragraphs.push(parseParagraph(p, `${idPrefix}-p${i}`, theme, null, () => null));
    }
  }
  return {
    id: idPrefix,
    colSpan: intAttr(tc, "gridSpan") ?? 1,
    rowSpan: intAttr(tc, "rowSpan") ?? 1,
    merged: tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1",
    fillColor: colorStyleFromContainer(directChildByTag(tcPr, "a:solidFill"), theme),
    borders: parseCellBorders(tcPr, theme),
    insets: parseCellInsets(tcPr),
    anchor: normalizeAnchor(tcPr?.getAttribute("anchor") ?? null),
    paragraphs,
  };
}

function parseTable(
  graphicFrame: Element,
  ordinal: number,
  theme: PptxTheme,
): PptxTableShape | null {
  const tbl = firstByTag(graphicFrame, "a:tbl");
  if (!tbl) return null;

  const cNvPr = firstByTag(graphicFrame, "p:cNvPr");
  const shapeId = cNvPr?.getAttribute("id") ?? `tbl${ordinal}`;

  const xfrm = firstByTag(graphicFrame, "p:xfrm");
  const off = xfrm ? firstByTag(xfrm, "a:off") : null;
  const ext = xfrm ? firstByTag(xfrm, "a:ext") : null;
  const box = applyGroupTransform(
    resolveGroupTransform(graphicFrame),
    intAttr(off, "x"),
    intAttr(off, "y"),
    intAttr(ext, "cx"),
    intAttr(ext, "cy"),
  );

  const grid = firstByTag(tbl, "a:tblGrid");
  const colWidthsEmu: number[] = [];
  if (grid) {
    const cols = grid.getElementsByTagName("a:gridCol");
    for (let c = 0; c < cols.length; c += 1) {
      colWidthsEmu.push(intAttr(cols.item(c), "w") ?? 0);
    }
  }

  const rowHeightsEmu: number[] = [];
  const rows: PptxTableCell[][] = [];
  const trNodes = directChildrenByTag(tbl, "a:tr");
  for (let r = 0; r < trNodes.length; r += 1) {
    const tr = trNodes[r];
    rowHeightsEmu.push(intAttr(tr, "h") ?? 0);
    const tcNodes = directChildrenByTag(tr, "a:tc");
    const rowCells: PptxTableCell[] = [];
    for (let c = 0; c < tcNodes.length; c += 1) {
      rowCells.push(parseCell(tcNodes[c], `${shapeId}-r${r}c${c}`, theme));
    }
    rows.push(rowCells);
  }

  return {
    shapeId,
    name: cNvPr?.getAttribute("name") ?? "",
    xEmu: box.x,
    yEmu: box.y,
    cxEmu: box.cx,
    cyEmu: box.cy,
    colWidthsEmu,
    rowHeightsEmu,
    rows,
  };
}

/** 解析一张幻灯片中的所有表格（p:graphicFrame 内含 a:tbl 者）。 */
export function parseTables(doc: Document, theme: PptxTheme): PptxTableShape[] {
  const out: PptxTableShape[] = [];
  const frames = doc.getElementsByTagName("p:graphicFrame");
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames.item(i);
    if (!frame) continue;
    const data = firstByTag(frame, "a:graphicData");
    if (data?.getAttribute("uri") !== TABLE_GRAPHIC_DATA_URI) continue;
    const table = parseTable(frame, i, theme);
    if (table) out.push({ ...table, order: treeOrderOf(frame) });
  }
  return out;
}
