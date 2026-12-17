/**
 * 写后校验（批注 / 修订写入的保险）：改写后的每个部件重新用 DOMParser 严格解析，再查关键约束——
 * - 良构：解析无任何 warning / error，且不含 XML 1.0 不允许的字符（xmldom 解析对这类字符不报错，单独查）；
 * - 修订 w:id 不重复；批注 w:id 不重复；
 * - commentRangeStart / commentRangeEnd 成对，锚点（含 commentReference）都有对应批注；
 * - moveFromRangeStart / moveToRangeStart 按 w:name 成对，每个 *RangeStart 都有同 id 的 *RangeEnd。
 * 约束按「改动前已有的问题不算」比较：只拦本次写入新引入的违例，老文档自带的重复 id 不会让所有写入失败。
 * 不通过抛 OFFICE_WRITE_VALIDATION_FAILED，调用方整批不写盘。
 */
import { DOCUMENT_XML } from "./docx-constants.mjs";
import { W_NS, parseXml, wAttr, wDescendants } from "./docx-dom.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

// eslint-disable-next-line no-control-regex
const INVALID_XML_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const REVISION_TAGS = [
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "rPrChange",
  "pPrChange",
  "tcPrChange",
  "tblPrChange",
  "trPrChange",
  "sectPrChange",
  "cellIns",
  "cellDel",
  "cellMerge",
];

function fail(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.WRITE_VALIDATION_FAILED, message);
}

function wellFormed(path, xml) {
  const bad = String(xml).match(INVALID_XML_CHAR_RE);
  if (bad) {
    const code = bad[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
    throw fail(`${path}: contains a character not allowed in XML (U+${code})`);
  }
  try {
    return parseXml(xml, path);
  } catch (error) {
    throw fail(String(error?.message ?? error));
  }
}

function tally(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function ids(doc, local) {
  return doc ? wDescendants(doc, local).map((el) => wAttr(el, "id")) : [];
}

function duplicates(values, label, out) {
  for (const [value, n] of tally(values.filter(Boolean))) if (n > 1) out.add(`${label} w:id ${value} is duplicated`);
}

function commentViolations(doc, comments, out) {
  const known = new Set(ids(comments, "comment"));
  duplicates(ids(comments, "comment"), "comment", out);
  const starts = tally(ids(doc, "commentRangeStart"));
  const ends = tally(ids(doc, "commentRangeEnd"));
  for (const id of new Set([...starts.keys(), ...ends.keys()])) {
    const [s, e] = [starts.get(id) ?? 0, ends.get(id) ?? 0];
    if (s !== e) out.add(`comment ${id}: commentRangeStart x${s} / commentRangeEnd x${e} are not paired`);
    else if (s > 1) out.add(`comment ${id}: range markers are duplicated`);
  }
  for (const id of new Set([...starts.keys(), ...ends.keys(), ...ids(doc, "commentReference")])) {
    if (!known.has(id)) out.add(`comment anchor ${id} has no comment in the comments part`);
  }
}

function moveViolations(doc, out) {
  const names = { moveFrom: new Set(), moveTo: new Set() };
  for (const kind of ["moveFrom", "moveTo"]) {
    const endIds = new Set(ids(doc, `${kind}RangeEnd`));
    for (const start of wDescendants(doc, `${kind}RangeStart`)) {
      names[kind].add(wAttr(start, "name"));
      if (!endIds.has(wAttr(start, "id"))) out.add(`${kind}RangeStart ${wAttr(start, "id")} has no ${kind}RangeEnd`);
    }
  }
  for (const name of names.moveFrom) if (!names.moveTo.has(name)) out.add(`move ${name}: moveFrom has no moveTo`);
  for (const name of names.moveTo) if (!names.moveFrom.has(name)) out.add(`move ${name}: moveTo has no moveFrom`);
}

/** state：{ doc, comments }（DOM，可为 null）→ 违例描述集合。 */
export function reviewViolations(state) {
  const out = new Set();
  if (!state.doc) return out;
  duplicates(REVISION_TAGS.flatMap((tag) => ids(state.doc, tag)), "revision", out);
  commentViolations(state.doc, state.comments, out);
  moveViolations(state.doc, out);
  return out;
}

function isCommentsPart(doc) {
  return doc?.documentElement?.namespaceURI === W_NS && doc.documentElement.localName === "comments";
}

function stateOf(parts, parse) {
  const state = { doc: null, comments: null };
  for (const [path, xml] of parts) {
    if (xml === null || xml === undefined) continue;
    const doc = parse(path, xml);
    if (path === DOCUMENT_XML) state.doc = doc;
    else if (isCommentsPart(doc)) state.comments = doc;
  }
  return state;
}

/**
 * before / after：Map<部件路径, XML 串 | null>（after 是本次要写回的部件，before 是同路径改动前的内容）。
 * 批注部件没改时也要参与锚点校验，由调用方放进两个 Map；内容没变的部件不重复做良构检查。
 */
export function validateWrittenParts(before, after) {
  const afterState = stateOf(after, (path, xml) => (before.get(path) === xml ? parseLoose(path, xml) : wellFormed(path, xml)));
  const beforeState = stateOf(before, parseLoose);
  const existing = reviewViolations(beforeState);
  const added = [...reviewViolations(afterState)].filter((v) => !existing.has(v));
  if (added.length > 0) throw fail(`write validation failed: ${added.join("; ")}`);
}

/** 改动前的部件：解析失败（老文档本身坏）就不参与比较。 */
function parseLoose(path, xml) {
  try {
    return parseXml(xml, path);
  } catch {
    return null;
  }
}
