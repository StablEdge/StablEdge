/**
 * 插删行列：被改表挂着的其它部件（绘图锚点、批注、旧式批注框 VML、线程批注、表格）。
 * 排序：区域里的批注跟着各行搬（permuteSheetNotes）。
 * 都通过工作表的 rels 找到；锚点里的行列是 0 基，这里换成 1 基再交给 xlsx-ref-shift.mjs。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { REF_AXIS, REF_CHANGE, parseRangeText, shiftIndex, shiftRangeText, shiftSpan } from "./xlsx-ref-shift.mjs";
import { replaceLiteral, replaceOpenAttrValue, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { attr, columnLabel, tagRe } from "./xlsx-xml.mjs";

const REL_KIND = Object.freeze({
  DRAWING: "/drawing",
  COMMENTS: "/comments",
  VML: "/vmlDrawing",
  THREADED: "/threadedComment",
  TABLE: "/table",
});

export function relsPathOf(partPath) {
  const slash = partPath.lastIndexOf("/");
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

/** rels 的 Target（相对部件所在目录）→ zip 内路径。 */
export function resolveTarget(partPath, target) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = partPath.split("/").slice(0, -1);
  for (const piece of target.split("/")) {
    if (piece === "..") parts.pop();
    else if (piece !== ".") parts.push(piece);
  }
  return parts.join("/");
}

/** 部件挂着的某类关系目标（按 Type 结尾匹配，如 "/drawing"）。 */
export function relatedParts(parts, partPath, kind) {
  const rels = parts.read(relsPathOf(partPath)) ?? "";
  return [...rels.matchAll(/<Relationship\b[^>]*>/g)]
    .filter((m) => attr(m[0], "Type").endsWith(kind) && attr(m[0], "TargetMode") !== "External")
    .map((m) => resolveTarget(partPath, attr(m[0], "Target")))
    .filter((path) => parts.has(path));
}

function anchorTag(change) {
  return change.axis === REF_AXIS.ROW ? "xdr:row" : "xdr:col";
}

function readPos(block, tag) {
  return Number(block.match(new RegExp(`<${tag}>(\\d+)</${tag}>`))?.[1] ?? NaN);
}

function writePos(block, tag, value) {
  return block.replace(new RegExp(`<${tag}>\\d+</${tag}>`), `<${tag}>${value}</${tag}>`);
}

/** 对象整块被删时 Excel 把它压到删除起点；这里同样处理，不删对象。 */
function shiftAnchor(anchor, change) {
  const tag = anchorTag(change);
  if (/editAs="absolute"/.test(anchor.match(/^<[^>]*>/)[0])) return anchor;
  const fromBlock = anchor.match(/<xdr:from>[\s\S]*?<\/xdr:from>/)?.[0];
  if (!fromBlock) return anchor;
  const from = readPos(fromBlock, tag) + 1;
  const toBlock = anchor.match(/<xdr:to>[\s\S]*?<\/xdr:to>/)?.[0];
  const to = toBlock ? readPos(toBlock, tag) + 1 : NaN;
  const oneCell = !toBlock || /editAs="oneCell"/.test(anchor);
  let nextFrom;
  let nextTo;
  if (oneCell) {
    nextFrom = shiftIndex(from, change) ?? change.start;
    nextTo = Number.isFinite(to) ? to + (nextFrom - from) : NaN;
  } else {
    [nextFrom, nextTo] = shiftSpan(from, to, change) ?? [change.start, change.start];
  }
  let next = anchor.replace(fromBlock, writePos(fromBlock, tag, nextFrom - 1));
  if (toBlock && Number.isFinite(nextTo)) next = next.replace(toBlock, writePos(toBlock, tag, Math.max(nextTo, nextFrom) - 1));
  return next;
}

function shiftDrawing(xml, change) {
  return xml.replace(/<xdr:(twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/xdr:\1>/g, (anchor) => shiftAnchor(anchor, change));
}

function shiftRefElements(xml, tag, change) {
  return xml.replace(tagRe(tag, "g"), (element) => {
    const open = element.match(new RegExp(`^<${tag}\\b[^>]*>`))[0];
    const next = shiftRangeText(attr(open, "ref"), change);
    return next === null ? "" : replaceLiteral(element, open, setOpenAttr(open, "ref", next));
  });
}

/** 旧式批注框：x:Row / x:Column 是 0 基；批注所在格被删时连框一起去掉。 */
function shiftVml(xml, change) {
  const tag = change.axis === REF_AXIS.ROW ? "x:Row" : "x:Column";
  return xml.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (shape) => {
    if (!/ObjectType="Note"/.test(shape)) return shape;
    const pos = readPos(shape, tag);
    if (!Number.isFinite(pos)) return shape;
    const next = shiftIndex(pos + 1, change);
    return next === null ? "" : writePos(shape, tag, next - 1);
  });
}

/** 表格：行方向整体搬或撑大；插删列只在不碰到表格列时支持（要改 tableColumns，先明确拒绝）。 */
function shiftTable(xml, change, path) {
  const open = xml.match(/<table\b[^>]*>/)?.[0];
  const box = open ? parseRangeText(attr(open, "ref")) : null;
  if (!box?.to) return xml;
  const key = change.axis === REF_AXIS.ROW ? "row" : "col";
  const [a, b] = [box.from[key], box.to[key]];
  const end = change.start + change.count - 1;
  const touches =
    change.mode === REF_CHANGE.INSERT ? change.start > a && change.start <= b : change.start <= b && end >= a;
  if (touches && (key === "col" || (change.mode === REF_CHANGE.DELETE && change.start <= a))) {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
      `${change.mode} ${change.axis}s would cut through the header or columns of table ${path}; not supported yet`,
    );
  }
  return xml.replace(/<(table|autoFilter|sortState)\b[^>]*>/g, (tag) => {
    const ref = attr(tag, "ref");
    const next = ref ? shiftRangeText(ref, change) : null;
    return next ? setOpenAttr(tag, "ref", next) : tag;
  });
}

const SHIFTERS = Object.freeze([
  [REL_KIND.DRAWING, (xml, change) => shiftDrawing(xml, change)],
  [REL_KIND.COMMENTS, (xml, change) => shiftRefElements(xml, "comment", change)],
  [REL_KIND.VML, (xml, change) => shiftVml(xml, change)],
  [REL_KIND.THREADED, (xml, change) => shiftRefElements(xml, "threadedComment", change)],
  [REL_KIND.TABLE, (xml, change, path) => shiftTable(xml, change, path)],
]);

/** 被改表挂着的全部部件。先全部算完再写：表格被切开等情况抛错时，一个部件都还没动。 */
export function shiftSheetParts(parts, sheetPath, change) {
  const writes = [];
  for (const [kind, shift] of SHIFTERS) {
    for (const path of relatedParts(parts, sheetPath, kind)) {
      const xml = parts.read(path);
      const next = xml === null ? xml : shift(xml, change, path);
      if (next !== xml) writes.push([path, next]);
    }
  }
  for (const [path, xml] of writes) parts.write(path, xml);
}

/**
 * 排序搬行时单格地址怎么走：格子在区域列内、行在 rowMap 里就换到新行，其余原样返回。
 * box 是 1 基 { top, bottom, left, right }；rowMap 是 1 基旧行号 → 新行号。区域地址（A1:B2）不动。
 */
export function moveCellRef(ref, box, rowMap) {
  const parsed = parseRangeText(ref);
  if (!parsed || parsed.to) return ref;
  const { col, row } = parsed.from;
  if (col < box.left || col > box.right || !rowMap.has(row)) return ref;
  return `${columnLabel(col - 1)}${rowMap.get(row)}`;
}

function permuteRefElements(xml, tag, box, rowMap) {
  return xml.replace(tagRe(tag, "g"), (element) => {
    const open = element.match(new RegExp(`^<${tag}\\b[^>]*>`))[0];
    const ref = attr(open, "ref");
    const next = moveCellRef(ref, box, rowMap);
    return next === ref ? element : replaceLiteral(element, open, replaceOpenAttrValue(open, "ref", next));
  });
}

/** 旧式批注框：x:Row 换到新行，x:Anchor 的上下两行（第 3、7 个数）跟着平移，框不留在原处。 */
function permuteVml(xml, box, rowMap) {
  return xml.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (shape) => {
    if (!/ObjectType="Note"/.test(shape)) return shape;
    const row = readPos(shape, "x:Row") + 1;
    const col = readPos(shape, "x:Column") + 1;
    if (!Number.isFinite(row) || !Number.isFinite(col) || col < box.left || col > box.right || !rowMap.has(row)) {
      return shape;
    }
    const delta = rowMap.get(row) - row;
    return writePos(shape, "x:Row", row - 1 + delta).replace(/<x:Anchor>([^<]*)<\/x:Anchor>/, (whole, text) => {
      const nums = text.split(",").map((piece) => Number(piece.trim()));
      if (nums.length !== 8 || nums.some((n) => !Number.isFinite(n))) return whole;
      nums[2] = Math.max(0, nums[2] + delta);
      nums[6] = Math.max(0, nums[6] + delta);
      return `<x:Anchor>${nums.join(", ")}</x:Anchor>`;
    });
  });
}

const NOTE_PERMUTERS = Object.freeze([
  [REL_KIND.COMMENTS, (xml, box, rowMap) => permuteRefElements(xml, "comment", box, rowMap)],
  [REL_KIND.VML, (xml, box, rowMap) => permuteVml(xml, box, rowMap)],
  [REL_KIND.THREADED, (xml, box, rowMap) => permuteRefElements(xml, "threadedComment", box, rowMap)],
]);

/** 排序后批注、旧式批注框、线程批注跟着各行走（Excel 一致）；行是一一对应的，不会撞到同一格。 */
export function permuteSheetNotes(parts, sheetPath, box, rowMap) {
  for (const [kind, permute] of NOTE_PERMUTERS) {
    for (const path of relatedParts(parts, sheetPath, kind)) {
      const xml = parts.read(path);
      const next = xml === null ? xml : permute(xml, box, rowMap);
      if (next !== xml) parts.write(path, next);
    }
  }
}
