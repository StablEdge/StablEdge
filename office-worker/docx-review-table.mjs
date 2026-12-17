/**
 * 表格级修订：表格属性修订（w:tblPrChange）、行插入 / 删除（w:trPr/w:ins|w:del）与行属性修订（w:trPrChange）、
 * 单元格插入 / 删除 / 合并（w:tcPr/w:cellIns|w:cellDel|w:cellMerge）与单元格属性修订（w:tcPrChange）。
 * 返回只含出现了的可选字段；传入 review 上下文时同时登记文档级修订列表。
 */
import { attr, balancedNodeXml, stripPropertyRevisions } from "./docx-xml.mjs";
import { formatChangeOf } from "./docx-review-format.mjs";
import { revisionMeta } from "./docx-review-scan.mjs";

const ROW_REVISION_RE = /<w:(ins|del)(?=[\s/>])[^>]*>/;
const CELL_REVISION_RE = /<w:(cellIns|cellDel|cellMerge)(?=[\s/>])[^>]*>/;
const ROW_KIND = { ins: "rowIns", del: "rowDel" };

function revisionOf(meta) {
  return { id: meta.id, author: meta.author, date: meta.date };
}

/** 表格属性修订：{ formatChange? }。where：{ blockId, absStart }。 */
export function reviewTable(tblXml, where, ctx) {
  const formatChange = formatChangeOf(balancedNodeXml(tblXml, "tblPr"), "tblPr");
  if (!formatChange) return {};
  ctx?.addRevision(where.absStart, { ...revisionOf(formatChange), kind: "tableFormat", blockId: where.blockId, formatChange });
  return { formatChange };
}

/** 行修订：{ revision?: { kind: "ins"|"del", id, author, date }, formatChange? }。where：{ blockId, rowId, absStart }。 */
export function reviewRow(rowXml, where, ctx) {
  const rawTrPr = balancedNodeXml(rowXml, "trPr");
  const out = {};
  const m = stripPropertyRevisions(rawTrPr).match(ROW_REVISION_RE);
  const at = { blockId: where.blockId, rowId: where.rowId };
  if (m) {
    out.revision = { kind: m[1], ...revisionMeta(m[0]) };
    ctx?.addRevision(where.absStart, { ...revisionOf(out.revision), kind: ROW_KIND[m[1]], ...at });
  }
  const formatChange = formatChangeOf(rawTrPr, "trPr");
  if (formatChange) {
    out.formatChange = formatChange;
    ctx?.addRevision(where.absStart, { ...revisionOf(formatChange), kind: "rowFormat", ...at, formatChange });
  }
  return out;
}

/**
 * 单元格修订：{ revision?: { kind: "cellIns"|"cellDel"|"cellMerge", id, author, date, vMerge?, vMergeOrig? },
 * formatChange? }。where：{ blockId, rowId, cellId, absStart }。
 */
export function reviewCell(cellXml, where, ctx) {
  const rawTcPr = balancedNodeXml(cellXml, "tcPr");
  const out = {};
  const m = stripPropertyRevisions(rawTcPr).match(CELL_REVISION_RE);
  const at = { blockId: where.blockId, rowId: where.rowId, cellId: where.cellId };
  if (m) {
    const revision = { kind: m[1], ...revisionMeta(m[0]) };
    const vMerge = attr(m[0], "vMerge");
    const vMergeOrig = attr(m[0], "vMergeOrig");
    if (vMerge) revision.vMerge = vMerge;
    if (vMergeOrig) revision.vMergeOrig = vMergeOrig;
    out.revision = revision;
    ctx?.addRevision(where.absStart, { ...revisionOf(revision), kind: m[1], ...at });
  }
  const formatChange = formatChangeOf(rawTcPr, "tcPr");
  if (formatChange) {
    out.formatChange = formatChange;
    ctx?.addRevision(where.absStart, { ...revisionOf(formatChange), kind: "cellFormat", ...at, formatChange });
  }
  return out;
}
