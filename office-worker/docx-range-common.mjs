/**
 * 跨段替换（docx_replace_range）两种写法共用的定位与切分。
 *
 * op：{ start: { paragraph_id, offset }, end: { paragraph_id, offset }, paragraphs: string[], tracked? }。
 * paragraph_id 只认正文顶层段落（`p<n>`，与 inspect 同口径），offset 是段内最终版文本偏移。
 * 两端必须是 w:body 的直接子段落（不在内容控件、表格里），中间的兄弟只能是段落、表格和区间标记。
 *
 * 切分口径：起点切在「偏移 ≥ a 的第一个有字单元」之前，终点切在「偏移 ≤ b 的最后一个有字单元」之后，
 * 正好压在两端的零长单元（图片、域符等）留在原处；切点落在不可编辑单元中间、复杂域中间，
 * 或要切开内容控件 / 简单域 / 公式时拒绝（OFFICE_OP_INVALID）。
 */
import { closestW, elementChildren, insertAfter, isElement, isW, setWAttr, wAttr, wDescendants } from "./docx-dom.mjs";
import { runUnits, splitUnits } from "./docx-run-units.mjs";
import { paragraphSpan } from "./docx-review-locate.mjs";
import { checkEditable } from "./docx-tracked-edit.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const BODY_PARAGRAPH_RE = /^p(\d+)$/;
/** 切点可以从中间劈开的行内包裹（劈开后右半是浅拷贝，修订包裹换新 w:id）。 */
const SPLITTABLE = new Set(["hyperlink", "ins", "del", "moveFrom", "moveTo", "smartTag", "customXml", "dir", "bdo"]);
const REVISION_WRAPPERS = new Set(["ins", "del", "moveFrom", "moveTo"]);
const WRAPPER_PROPS = new Set(["smartTagPr", "customXmlPr"]);
const DELETED_WRAPPERS = new Set(["del", "moveFrom"]);
/** 正文里夹在两端段落之间、可以随区间一起处理的非块元素。 */
export const RANGE_MARKERS = new Set([
  "bookmarkStart",
  "bookmarkEnd",
  "permStart",
  "permEnd",
  "proofErr",
  "commentRangeStart",
  "commentRangeEnd",
  "moveFromRangeStart",
  "moveFromRangeEnd",
  "moveToRangeStart",
  "moveToRangeEnd",
]);
const BODY_BLOCKS = new Set(["p", "tbl"]);
const FIELD_BEGIN = "begin";
const FIELD_END = "end";

export function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `docx_replace_range: ${message}`);
}

function readPoint(point, label) {
  const id = String(point?.paragraph_id ?? "");
  const match = id.match(BODY_PARAGRAPH_RE);
  if (!match) throw invalid(`${label}.paragraph_id must be a body paragraph id (p<n>), got ${JSON.stringify(id)}`);
  const offset = point?.offset;
  if (!Number.isInteger(offset) || offset < 0) throw invalid(`${label}.offset must be a non-negative integer`);
  return { id, index: Number(match[1]), offset };
}

function readTexts(paragraphs) {
  const texts = paragraphs ?? [];
  if (!Array.isArray(texts) || texts.some((text) => typeof text !== "string")) {
    throw invalid("paragraphs must be an array of strings");
  }
  return texts.length === 0 ? [""] : texts;
}

function nextElement(node) {
  let cur = node?.nextSibling ?? null;
  while (cur && !isElement(cur)) {
    if (String(cur.nodeValue ?? "").trim()) throw invalid("unexpected text between paragraphs");
    cur = cur.nextSibling;
  }
  return cur;
}

function hasContent(node, step) {
  for (let cur = node[step]; cur; cur = cur[step]) {
    if (isElement(cur) ? !isW(cur, WRAPPER_PROPS) : String(cur.nodeValue ?? "").trim()) return true;
  }
  return false;
}

/** 让段落 pEl 的顶层在 node 之前出现一个边界，返回边界后的第一个顶层节点。 */
function cutBefore(pEl, node, ids) {
  let cur = node;
  while (cur.parentNode !== pEl) {
    const parent = cur.parentNode;
    if (!hasContent(cur, "previousSibling")) {
      cur = parent;
      continue;
    }
    if (!isW(parent, SPLITTABLE)) throw invalid("range boundary is inside a content control, field or equation");
    const clone = parent.cloneNode(false);
    for (const prop of elementChildren(parent)) if (isW(prop, WRAPPER_PROPS)) clone.appendChild(prop.cloneNode(true));
    if (isW(parent, REVISION_WRAPPERS)) setWAttr(clone, "id", ids.next());
    for (let moving = cur; moving; ) {
      const next = moving.nextSibling;
      clone.appendChild(moving);
      moving = next;
    }
    insertAfter(clone, parent);
    cur = clone;
  }
  return cur;
}

function cutAfter(pEl, node, ids) {
  let cur = node;
  while (cur.parentNode !== pEl && !hasContent(cur, "nextSibling")) cur = cur.parentNode;
  if (cur.parentNode === pEl) return nextElement(cur);
  return cutBefore(pEl, nextElement(cur), ids);
}

/** 段落里 pPr 之后的第一个元素（没有内容时为 null）。 */
export function firstContent(pEl) {
  return elementChildren(pEl).find((el) => !isW(el, "pPr")) ?? null;
}

/** from（含）到 to（不含）之间的同级元素；from 为 null 时为空。 */
export function elementsBetween(from, to) {
  const out = [];
  for (let cur = from; cur && cur !== to; cur = nextElement(cur)) out.push(cur);
  return out;
}

/** 段落 pPr 之后、to 之前的内容元素。 */
export function contentBefore(pEl, to) {
  return elementsBetween(firstContent(pEl), to);
}

function fieldDepths(units) {
  const before = [];
  let depth = 0;
  for (const unit of units) {
    before.push(depth);
    for (const fld of wDescendants(unit.el, "fldChar")) {
      const type = wAttr(fld, "fldCharType");
      if (type === FIELD_BEGIN) depth += 1;
      else if (type === FIELD_END) depth = Math.max(0, depth - 1);
    }
  }
  before.push(depth);
  return before;
}

/**
 * 起点落在域里（begin 之后）时，往前跨过零长单元（域符、域代码）退到域外，整个域归入区间；
 * 要跨过有字的单元才能退出去时说明起点在域结果中间，拒绝。终点同理往后。
 */
function widenStart(units, index) {
  const depths = fieldDepths(units);
  let i = index;
  while (i > 0 && depths[i] > 0 && units[i - 1].text.length === 0) i -= 1;
  if (depths[i] > 0) throw invalid("range boundary is inside a field");
  return i;
}

function widenEnd(units, index) {
  const depths = fieldDepths(units);
  let i = index;
  while (i < units.length && depths[i] > 0 && units[i].text.length === 0) i += 1;
  if (depths[i] > 0) throw invalid("range boundary is inside a field");
  return i;
}

function firstTextAtOrAfter(units, offset) {
  const index = units.findIndex((u) => u.text.length > 0 && u.s >= offset);
  return index < 0 ? units.length : index;
}

function afterLastTextUpTo(units, offset) {
  return units.findLastIndex((u) => u.text.length > 0 && u.e <= offset) + 1;
}

function textLength(units) {
  return units.at(-1)?.e ?? 0;
}

function middleSiblings(S, E, startIndex) {
  const middle = [];
  const ids = [];
  for (let cur = nextElement(S); cur !== E; cur = nextElement(cur)) {
    if (!cur) throw invalid("start must come before end");
    if (!isW(cur, BODY_BLOCKS) && !isW(cur, RANGE_MARKERS)) throw invalid(`range crosses an unsupported body element (w:${cur.localName})`);
    if (isW(cur, "p")) ids.push(`p${startIndex + ids.length + 1}`);
    middle.push(cur);
  }
  return { middle, ids };
}

/**
 * 解析并校验区间，切开两端的 run：返回 { S, E, same, a, b, texts, sUnits, eUnits, startIdx, endIdx,
 * middle（两端之间的顶层元素）, middleParagraphs: [{ pEl, units }] }。
 */
export function prepareRange(ctx, op) {
  const texts = readTexts(op.paragraphs);
  const start = readPoint(op.start, "start");
  const end = readPoint(op.end, "end");
  if (start.index > end.index || (start.index === end.index && start.offset > end.offset)) {
    throw invalid("start must come before end");
  }
  const sSpan = paragraphSpan(ctx.scan, start.id);
  const eSpan = paragraphSpan(ctx.scan, end.id);
  const S = ctx.locate(sSpan.start);
  const E = ctx.locate(eSpan.start);
  if (!isW(S, "p") || !isW(E, "p")) throw new Error("range endpoints not found in document DOM");
  if (!isW(S.parentNode, "body") || !isW(E.parentNode, "body")) throw invalid("range endpoints must be body paragraphs");
  const same = S === E;
  const { middle, ids } = same ? { middle: [], ids: [] } : middleSiblings(S, E, start.index);
  if (!same && `p${start.index + ids.length + 1}` !== end.id) throw invalid("paragraph ids do not match the document");
  const middleParagraphs = ids.map((id) => {
    const span = paragraphSpan(ctx.scan, id);
    return { pEl: ctx.locate(span.start), units: runUnits(ctx, span) };
  });
  let sUnits = runUnits(ctx, sSpan);
  let eUnits = same ? sUnits : runUnits(ctx, eSpan);
  const a = start.offset;
  const b = end.offset;
  if (a > textLength(sUnits) || b > textLength(eUnits)) throw invalid("offset is beyond the paragraph text");
  checkEditable(sUnits, a, a);
  checkEditable(eUnits, b, b);
  if (same) {
    sUnits = splitUnits(ctx.doc, sUnits, [a, b], ctx.ids);
    eUnits = sUnits;
  } else {
    sUnits = splitUnits(ctx.doc, sUnits, [a], ctx.ids);
    eUnits = splitUnits(ctx.doc, eUnits, [b], ctx.ids);
  }
  const startIdx = widenStart(sUnits, firstTextAtOrAfter(sUnits, a));
  const endIdx = same && a === b ? startIdx : widenEnd(eUnits, afterLastTextUpTo(eUnits, b));
  return { S, E, same, a, b, texts, sUnits, eUnits, startIdx, endIdx, middle, middleParagraphs };
}

/** 是否什么都不用改：同段同一点、只插入空串。 */
export function isNoop(range) {
  return range.same && range.a === range.b && range.texts.length === 1 && range.texts[0] === "";
}

/** 在首段起点切出顶层边界，返回边界后的第一个顶层节点（null = 段末）。 */
export function cutStart(ctx, range) {
  const { S, sUnits, startIdx } = range;
  return startIdx < sUnits.length ? cutBefore(S, sUnits[startIdx].el, ctx.ids) : null;
}

/** 在末段终点切出顶层边界（同段同一点时与起点同一处）。 */
export function cutEnd(ctx, range) {
  const { E, eUnits, endIdx } = range;
  if (range.same && range.a === range.b) return cutStart(ctx, range);
  return endIdx > 0 ? cutAfter(E, eUnits[endIdx - 1].el, ctx.ids) : firstContent(E);
}

/** 两端都切：{ startCut, endCut }。先切终点：同段时切起点不会挪动终点那一侧的节点。 */
export function cutRange(ctx, range) {
  if (range.same && range.a === range.b) {
    const cut = cutStart(ctx, range);
    return { startCut: cut, endCut: cut };
  }
  const endCut = cutEnd(ctx, range);
  return { startCut: cutStart(ctx, range), endCut };
}

/** 单元是否已在删除类修订里（w:del / w:moveFrom）。 */
export function isAlreadyDeleted(unit) {
  return closestW(unit.el, DELETED_WRAPPERS, closestW(unit.el, "p")) !== null;
}
