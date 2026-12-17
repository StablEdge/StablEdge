/**
 * 接受 / 拒绝修订的 DOM 变换（单条修订元素级）。定位与批量顺序见 docx-revision-ops.mjs。
 *
 * - run 级包裹（ins / del / moveFrom / moveTo）：「去掉」的一方（接受时 del / moveFrom，拒绝时 ins / moveTo）
 *   连内容删掉，另一方拆包裹留内容（del / moveFrom 拆包时 delText → t、delInstrText → instrText）；
 *   删掉前先把批注 / 书签区间标记挪到外面，免得留下孤立的 commentRangeEnd。
 * - 段落标记（pPr/rPr 里的 ins / del / moveFrom / moveTo）：去掉标记；标记本身被删时（接受删除、拒绝插入）
 *   本段与下一段真正合并：本段内容挪到下一段开头，合并后的段落沿用下一段的段落属性（段落属性跟着段落标记走）。
 * - 格式修订（*PrChange）：接受删掉修订元素；拒绝用旧属性重建，属性里另有归属的子元素（段落标记 rPr、
 *   节属性、单元格 / 行修订标记、页眉页脚引用等）原样保留。
 * - 行 / 单元格：行被删（接受 rowDel、拒绝 rowIns）删 w:tr，表格删空时删表格；单元格同理。
 */
import {
  closestW,
  createW,
  elementChildren,
  insertInOrder,
  isEmptyElement,
  isW,
  remove,
  unwrap,
  wAttr,
  wChild,
  wChildren,
  wDescendants,
} from "./docx-dom.mjs";
import { pruneEmptyWrappers } from "./docx-tracked-edit.mjs";
import { renameTextElements } from "./docx-run-units.mjs";

const REMOVAL_WRAPPERS = new Set(["del", "moveFrom"]);
const HOISTED_MARKERS = new Set(["commentRangeStart", "commentRangeEnd", "bookmarkStart", "bookmarkEnd"]);
/** 格式修订拒绝时保留的子元素：lead 放在旧属性前，trail 放在后（与 schema 顺序一致）。 */
const FORMAT_KEEPS = {
  rPr: { lead: ["ins", "del", "moveFrom", "moveTo"], trail: [] },
  pPr: { lead: [], trail: ["rPr", "sectPr"] },
  tcPr: { lead: [], trail: ["cellIns", "cellDel", "cellMerge"] },
  trPr: { lead: [], trail: ["ins", "del"] },
  sectPr: { lead: ["headerReference", "footerReference"], trail: [] },
};
const TCPR_ORDER = [
  "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar", "textDirection",
  "tcFitText", "vAlign", "hideMark", "headers", "cellIns", "cellDel", "cellMerge", "tcPrChange",
];

/** 包裹被接受 / 拒绝后是否连内容删除。 */
export function isRemovedWrapper(kind, accept) {
  return accept ? REMOVAL_WRAPPERS.has(kind) : kind === "ins" || kind === "moveTo";
}

function hoistMarkers(el) {
  for (const tag of HOISTED_MARKERS) {
    for (const marker of wDescendants(el, tag)) el.parentNode.insertBefore(marker, el);
  }
}

function restoreDeletedText(doc, wrapper) {
  for (const tag of ["delText", "delInstrText"]) {
    for (const el of wDescendants(wrapper, tag)) {
      if (closestW(el, REMOVAL_WRAPPERS, wrapper)) continue;
      renameTextElements(doc, el.parentNode, tag === "delText" ? { delText: "t" } : { delInstrText: "instrText" });
    }
  }
}

/** run 级包裹 w:ins / w:del / w:moveFrom / w:moveTo。 */
export function applyWrapper(doc, wrapper, accept) {
  const parent = wrapper.parentNode;
  const paragraph = closestW(wrapper, "p");
  if (isRemovedWrapper(wrapper.localName, accept)) {
    hoistMarkers(wrapper);
    remove(wrapper);
    pruneEmptyWrappers(parent, paragraph);
    return;
  }
  if (REMOVAL_WRAPPERS.has(wrapper.localName)) restoreDeletedText(doc, wrapper);
  unwrap(wrapper);
}

/** 本段内容挪到下一段开头（下一段的 pPr 之后），删掉本段；下一个兄弟不是段落时只返回 false。 */
function mergeWithNext(p) {
  const next = elementChildren(p.parentNode).find((el, i, all) => all[i - 1] === p) ?? null;
  if (!isW(next, "p")) return false;
  const anchor = wChild(next, "pPr")?.nextSibling ?? next.firstChild;
  for (const child of elementChildren(p)) {
    if (isW(child, "pPr")) continue;
    next.insertBefore(child, anchor);
  }
  remove(p);
  return true;
}

/** 合并不了（后面是表格 / 单元格末段）时：空段且容器里还有别的段落就整段删掉，否则只去标记。 */
function dropEmptyParagraph(p) {
  const contentless = elementChildren(p).every((child) => isW(child, "pPr"));
  const siblings = wChildren(p.parentNode, "p");
  if (contentless && siblings.length > 1 && !wChild(wChild(p, "pPr"), "sectPr")) remove(p);
}

/** 段落标记修订：marker 是 pPr/rPr 下的 ins / del / moveFrom / moveTo。 */
export function applyMark(marker, accept) {
  const p = closestW(marker, "p");
  const removed = isRemovedWrapper(marker.localName, accept);
  const rPr = marker.parentNode;
  remove(marker);
  if (isEmptyElement(rPr)) remove(rPr);
  if (removed && p && !mergeWithNext(p)) dropEmptyParagraph(p);
}

/** 格式修订：change 是 <X>Change，父元素是 <X>（rPr / pPr / tcPr / trPr / tblPr / sectPr / tblPrEx / tblGrid）。 */
export function applyFormat(change, accept) {
  const props = change.parentNode;
  remove(change);
  if (accept) return;
  const keeps = FORMAT_KEEPS[props.localName] ?? { lead: [], trail: [] };
  const keepNames = new Set([...keeps.lead, ...keeps.trail]);
  const current = elementChildren(props);
  const lead = current.filter((el) => keeps.lead.includes(el.localName) && isW(el, el.localName));
  const trail = current.filter((el) => keeps.trail.includes(el.localName) && isW(el, el.localName));
  const old = wChild(change, props.localName);
  const restored = elementChildren(old).filter((el) => !(isW(el, el.localName) && keepNames.has(el.localName)));
  while (props.firstChild) props.removeChild(props.firstChild);
  for (const el of [...lead, ...restored, ...trail]) props.appendChild(el);
}

function removeTable(tbl) {
  const container = tbl.parentNode;
  remove(tbl);
  if (isW(container, "tc") && wChildren(container, "p").length === 0) container.appendChild(createW(tbl.ownerDocument, "p"));
}

function removeRow(tr) {
  const tbl = tr.parentNode;
  remove(tr);
  if (wChildren(tbl, "tr").length === 0) removeTable(tbl);
}

/** 行修订：marker 是 trPr 下的 ins / del。 */
export function applyRow(marker, accept) {
  const tr = closestW(marker, "tr");
  const removed = marker.localName === "ins" ? !accept : accept;
  if (removed) {
    removeRow(tr);
    return;
  }
  const trPr = marker.parentNode;
  remove(marker);
  if (isEmptyElement(trPr)) remove(trPr);
}

function setVMerge(tcPr, value) {
  for (const el of wChildren(tcPr, "vMerge")) remove(el);
  if (!value) return;
  const vMerge = createW(tcPr.ownerDocument, "vMerge", value === "rest" ? { val: "restart" } : {});
  insertInOrder(tcPr, vMerge, TCPR_ORDER);
}

/** 单元格修订：marker 是 tcPr 下的 cellIns / cellDel / cellMerge。 */
export function applyCell(marker, accept) {
  const tcPr = marker.parentNode;
  const tc = closestW(marker, "tc");
  if (marker.localName === "cellMerge") {
    setVMerge(tcPr, wAttr(marker, accept ? "vMerge" : "vMergeOrig"));
    remove(marker);
    return;
  }
  const removed = marker.localName === "cellIns" ? !accept : accept;
  if (!removed) {
    remove(marker);
    return;
  }
  const tr = tc.parentNode;
  remove(tc);
  if (wChildren(tr, "tc").length === 0) removeRow(tr);
}

/** 去掉某次移动（w:name）两端的区间标记 moveFrom/moveToRangeStart 与同 id 的 RangeEnd。 */
export function removeMoveRanges(doc, name) {
  for (const kind of ["moveFrom", "moveTo"]) {
    const starts = wDescendants(doc, `${kind}RangeStart`).filter((el) => wAttr(el, "name") === name);
    const ids = new Set(starts.map((el) => wAttr(el, "id")));
    for (const el of starts) remove(el);
    for (const el of wDescendants(doc, `${kind}RangeEnd`)) if (ids.has(wAttr(el, "id"))) remove(el);
  }
}

const WRAPPER_TAGS = new Set(["ins", "del", "moveFrom", "moveTo"]);
const CELL_TAGS = new Set(["cellIns", "cellDel", "cellMerge"]);
const MARK_OF = { ins: "markIns", del: "markDel", moveFrom: "markMoveFrom", moveTo: "markMoveTo" };
const ROW_OF = { ins: "rowIns", del: "rowDel" };

/** DOM 里一个元素是哪类修订（与 inspect 的 kind 同名；格式修订统一为 format）；不是修订返回 null。 */
function sweptKind(el) {
  const local = el.localName;
  if (local.endsWith("PrChange") || local === "tblGridChange" || local === "tblPrExChange") return "format";
  if (CELL_TAGS.has(local)) return local;
  if (!WRAPPER_TAGS.has(local)) return null;
  const parent = el.parentNode;
  if (isW(parent, "rPr")) return isW(parent.parentNode, "pPr") ? MARK_OF[local] : null;
  if (isW(parent, "trPr")) return ROW_OF[local] ?? null;
  if (isW(parent, "numPr")) return null;
  return local;
}

/**
 * 「全部接受 / 拒绝」直接扫 DOM（不经修订汇总），嵌套表格、内容控件里的修订也覆盖到。
 * 已在格式修订旧属性里的标记（*PrChange 的后代）不算。authors：Set 或 null。返回 [{ rev: { kind, pos }, el }]，
 * pos 是文档顺序序号。
 */
export function sweepRevisions(doc, authors) {
  const out = [];
  const walk = (node, insideChange) => {
    for (const el of elementChildren(node)) {
      const kind = insideChange || !isW(el, el.localName) ? null : sweptKind(el);
      if (kind && (!authors || authors.has(wAttr(el, "author")))) out.push({ rev: { kind, pos: out.length }, el });
      walk(el, insideChange || kind === "format");
    }
  };
  walk(doc, false);
  return out;
}

/** 去掉全部（或这些作者的）移动区间标记；返回是否删了东西。 */
export function removeAllMoveRanges(doc, authors) {
  let removed = false;
  for (const kind of ["moveFrom", "moveTo"]) {
    const starts = wDescendants(doc, `${kind}RangeStart`).filter((el) => !authors || authors.has(wAttr(el, "author")));
    const ids = new Set(starts.map((el) => wAttr(el, "id")));
    for (const el of starts) remove(el);
    for (const el of wDescendants(doc, `${kind}RangeEnd`)) if (ids.has(wAttr(el, "id"))) remove(el);
    removed ||= starts.length > 0;
  }
  return removed;
}

