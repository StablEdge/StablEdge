/**
 * 接受 / 拒绝修订（逐条与全部）。
 *
 * 定位：先用 docx-review-locate.mjs 重新扫描出与 inspect 同序同 key 的修订汇总，按 key + 位置字段 +
 * 类型 / 作者 / 日期核对（verifyRevisionTarget），再按扫描记下的偏移在 DOM 里找到修订元素；
 * 元素对不上（类型或 w:id 不同）一律 OFFICE_REVISION_MISMATCH，不猜。
 * 移动（moveFrom / moveTo 及其段落标记）按 moveName 成对处理：接受或拒绝一端，另一端同时处理，
 * 两端的区间标记一并去掉。
 *
 * 批量顺序：格式 → 单元格 → 行 → 要删的包裹 → 要拆的包裹 → 段落标记（倒序，连续合并时从后往前）→ 移动区间。
 * 前面的步骤可能把后面的元素连同祖先一起删掉，已脱离文档的元素跳过。
 */
import { isAttached, isW, wAttr, wChild } from "./docx-dom.mjs";
import { paragraphSpan, verifyRevisionTarget } from "./docx-review-locate.mjs";
import {
  applyCell,
  applyFormat,
  applyMark,
  applyRow,
  applyWrapper,
  isRemovedWrapper,
  removeAllMoveRanges,
  removeMoveRanges,
  sweepRevisions,
} from "./docx-revision-apply.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const CONTENT_KINDS = new Set(["ins", "del", "moveFrom", "moveTo"]);
const MARK_KINDS = { markIns: "ins", markDel: "del", markMoveFrom: "moveFrom", markMoveTo: "moveTo" };
const MOVE_KINDS = new Set(["moveFrom", "moveTo", "markMoveFrom", "markMoveTo"]);
const ROW_KINDS = { rowIns: "ins", rowDel: "del" };
const CELL_KINDS = new Set(["cellIns", "cellDel", "cellMerge"]);
/** 格式修订：kind → [宿主元素, 属性元素]（修订元素是属性元素下的 <属性>Change）。 */
const FORMAT_KINDS = {
  runFormat: ["r", "rPr"],
  paragraphFormat: ["p", "pPr"],
  tableFormat: ["tbl", "tblPr"],
  rowFormat: ["tr", "trPr"],
  cellFormat: ["tc", "tcPr"],
};

function mismatch(rev, why) {
  return new OfficeWorkerError(
    OFFICE_WORKER_ERROR.REVISION_MISMATCH,
    `revision ${rev.key} (${rev.kind}) not found in the document (${why}); re-inspect the document`,
  );
}

function paragraphOf(ctx, rev) {
  const p = ctx.locate(paragraphSpan(ctx.scan, rev.paragraphId).start);
  if (!isW(p, "p")) throw mismatch(rev, "paragraph element missing");
  return p;
}

function child(el, ...path) {
  return path.reduce((cur, local) => wChild(cur, local), el);
}

/** 修订汇总条目 → 修订元素（包裹 / 标记 / *Change）。 */
function elementOf(ctx, rev) {
  const { kind } = rev;
  if (CONTENT_KINDS.has(kind)) return ctx.locate(rev.pos);
  if (MARK_KINDS[kind]) return child(paragraphOf(ctx, rev), "pPr", "rPr", MARK_KINDS[kind]);
  if (kind === "markFormat") return child(paragraphOf(ctx, rev), "pPr", "rPr", "rPrChange");
  if (kind === "sectionFormat") {
    const sectPr = rev.paragraphId ? child(paragraphOf(ctx, rev), "pPr", "sectPr") : ctx.locate(rev.pos);
    return isW(sectPr, "sectPr") ? wChild(sectPr, "sectPrChange") : null;
  }
  if (FORMAT_KINDS[kind]) {
    const [host, props] = FORMAT_KINDS[kind];
    const el = ctx.locate(rev.pos);
    return isW(el, host) ? child(el, props, `${props}Change`) : null;
  }
  if (ROW_KINDS[kind]) {
    const tr = ctx.locate(rev.pos);
    return isW(tr, "tr") ? child(tr, "trPr", ROW_KINDS[kind]) : null;
  }
  if (CELL_KINDS.has(kind)) {
    const tc = ctx.locate(rev.pos);
    return isW(tc, "tc") ? child(tc, "tcPr", kind) : null;
  }
  throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `revision kind ${kind} cannot be accepted or rejected`);
}

function resolve(ctx, rev) {
  const el = elementOf(ctx, rev);
  if (!el) throw mismatch(rev, "element missing");
  const expected = CONTENT_KINDS.has(rev.kind) ? rev.kind : null;
  if (expected && !isW(el, expected)) throw mismatch(rev, `found ${el.localName}`);
  if (rev.id !== undefined && wAttr(el, "id") !== String(rev.id)) throw mismatch(rev, `w:id is ${wAttr(el, "id")}`);
  return { rev, el };
}

function phaseOf(item, accept) {
  const { kind } = item.rev;
  if (FORMAT_KINDS[kind] || kind === "markFormat" || kind === "sectionFormat" || kind === "format") return 0;
  if (CELL_KINDS.has(kind)) return 1;
  if (ROW_KINDS[kind]) return 2;
  if (CONTENT_KINDS.has(kind)) return isRemovedWrapper(kind, accept) ? 3 : 4;
  return 5;
}

function transform(ctx, item, accept) {
  const { kind } = item.rev;
  if (CONTENT_KINDS.has(kind)) applyWrapper(ctx.doc, item.el, accept);
  else if (MARK_KINDS[kind]) applyMark(item.el, accept);
  else if (ROW_KINDS[kind]) applyRow(item.el, accept);
  else if (CELL_KINDS.has(kind)) applyCell(item.el, accept);
  else applyFormat(item.el, accept);
}

/** items：[{ rev: { kind, pos, moveName? }, el }]（先全部解析完再动 DOM）。返回是否有改动。 */
function applyResolved(ctx, items, accept) {
  const ordered = items
    .map((item, order) => ({ ...item, order, phase: phaseOf(item, accept), pos: item.rev.pos }))
    .sort((a, b) => a.phase - b.phase || (a.phase === 5 ? b.pos - a.pos : a.pos - b.pos) || a.order - b.order);
  for (const item of ordered) {
    if (isAttached(item.el, ctx.doc)) transform(ctx, item, accept);
  }
  const names = new Set(items.map((item) => item.rev.moveName).filter(Boolean));
  for (const name of names) removeMoveRanges(ctx.doc, name);
  return items.length > 0;
}

/** 把同一次移动（moveName 相同）的其它修订补进来。 */
function withMovePartners(scan, revisions) {
  const names = new Set(revisions.filter((r) => MOVE_KINDS.has(r.kind) && r.moveName).map((r) => r.moveName));
  const keys = new Set(revisions.map((r) => r.key));
  const partners = scan.revisions.filter((r) => !keys.has(r.key) && MOVE_KINDS.has(r.kind) && names.has(r.moveName));
  return [...revisions, ...partners];
}

/** docx_accept_revision / docx_reject_revision：op 即修订目标（见 verifyRevisionTarget）。 */
export function applyRevisionOp(ctx, op, accept) {
  const found = verifyRevisionTarget(ctx.scan, op);
  const items = withMovePartners(ctx.scan, [found]).map((rev) => resolve(ctx, rev));
  return applyResolved(ctx, items, accept);
}

/**
 * docx_accept_all_revisions / docx_reject_all_revisions：直接扫 DOM（不依赖修订汇总的位置，嵌套表格也覆盖），
 * authors 给了就只处理这些作者的修订与移动区间。
 */
export function applyAllRevisions(ctx, op, accept) {
  const authors = op.authors === undefined || op.authors === null ? null : op.authors;
  if (authors !== null && (!Array.isArray(authors) || authors.some((a) => typeof a !== "string"))) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "authors must be an array of strings");
  }
  const filter = authors ? new Set(authors) : null;
  const items = sweepRevisions(ctx.doc, filter);
  const changed = applyResolved(ctx, items, accept);
  return removeAllMoveRanges(ctx.doc, filter) || changed;
}
