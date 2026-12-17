/**
 * 正文里的批注锚点：commentRangeStart / commentRangeEnd 与引用 run（w:r/w:commentReference）。
 * 偏移口径与 inspect 的 comment.anchor.offset 一致：段落最终版 text 里的 UTF-16 偏移。
 * 引用 run 放在 commentRangeEnd 之后，并跳出 ins / del / moveFrom / moveTo 包裹（否则会变成被插入 / 被删除的引用）。
 */
import { closestW, createW, elementChildren, insertAfter, isW, remove, wAttr, wDescendants } from "./docx-dom.mjs";
import { paragraphSpan } from "./docx-review-locate.mjs";
import { runUnits, splitUnits } from "./docx-run-units.mjs";
import { pruneEmptyWrappers } from "./docx-tracked-edit.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const RUN_WRAPPERS = new Set(["ins", "del", "moveFrom", "moveTo"]);

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

function referenceRun(doc, id) {
  const run = createW(doc, "r");
  run.appendChild(createW(doc, "commentReference", { id }));
  return run;
}

function outsideWrappers(node) {
  let cur = node;
  while (isW(cur.parentNode, RUN_WRAPPERS)) cur = cur.parentNode;
  return cur;
}

function checkOffset(text, value, name) {
  if (!Number.isInteger(value) || value < 0 || value > text.length) {
    throw invalid(`${name} must be an integer between 0 and ${text.length}`);
  }
  const high = text.charCodeAt(value - 1);
  const low = text.charCodeAt(value);
  if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
    throw invalid(`${name} ${value} falls inside a surrogate pair`);
  }
}

/**
 * 在段落 [start, end) 上加锚点（start / end 缺省为整段）。ctx：{ doc, docXml, locate, scan, ids }。
 * 切点压在不可编辑 run（域结果等）中间时拒绝（OFFICE_OP_INVALID）。
 */
export function addAnchors(ctx, op, id) {
  const { doc } = ctx;
  const span = paragraphSpan(ctx.scan, op.paragraph_id);
  const pEl = ctx.locate(span.start);
  if (!isW(pEl, "p")) throw new Error(`paragraph ${op.paragraph_id} not found in document DOM`);
  let units = runUnits(ctx, span);
  const text = units.map((u) => u.text).join("");
  const start = op.start ?? 0;
  const end = op.end ?? text.length;
  checkOffset(text, start, "start");
  checkOffset(text, end, "end");
  if (start > end) throw invalid("start must not be greater than end");
  if (units.some((u) => !u.editable && u.text && [start, end].some((c) => u.s < c && c < u.e))) {
    throw invalid("comment range would split a non-editable run (field result, symbol, etc.)");
  }
  units = splitUnits(doc, units, [start, end], ctx.ids).filter((u) => u.text.length > 0);
  const rangeStart = createW(doc, "commentRangeStart", { id });
  const rangeEnd = createW(doc, "commentRangeEnd", { id });
  const first = units.find((u) => u.s >= start);
  if (first && (start < end || first.s === start)) first.el.parentNode.insertBefore(rangeStart, first.el);
  else pEl.appendChild(rangeStart);
  if (start === end) insertAfter(rangeEnd, rangeStart);
  else insertAfter(rangeEnd, units.findLast((u) => u.e <= end).el);
  insertAfter(referenceRun(doc, id), outsideWrappers(rangeEnd));
}

function markerOf(doc, local, id) {
  return wDescendants(doc, local).find((el) => wAttr(el, "id") === id) ?? null;
}

/** 回复的锚点：区间标记紧跟在被回复批注的区间标记后，引用 run 紧跟在它的引用 run 后（Word 的写法）。 */
export function addReplyAnchors(doc, parentId, id) {
  const start = markerOf(doc, "commentRangeStart", parentId);
  const end = markerOf(doc, "commentRangeEnd", parentId);
  const reference = markerOf(doc, "commentReference", parentId);
  if (start && end) {
    insertAfter(createW(doc, "commentRangeStart", { id }), start);
    insertAfter(createW(doc, "commentRangeEnd", { id }), end);
  }
  const after = reference ? closestW(reference, "r") ?? reference : end;
  if (after) insertAfter(referenceRun(doc, id), outsideWrappers(after));
  return Boolean(after || start);
}

/** 删掉这些批注 id 的全部锚点；只剩 rPr 的引用 run 一并删除。返回是否有改动。 */
export function removeAnchors(doc, ids) {
  const wanted = new Set(ids);
  let changed = false;
  for (const local of ["commentRangeStart", "commentRangeEnd", "commentReference"]) {
    for (const el of wDescendants(doc, local)) {
      if (!wanted.has(wAttr(el, "id"))) continue;
      const run = local === "commentReference" ? closestW(el, "r") : null;
      let parent = el.parentNode;
      remove(el);
      if (run && elementChildren(run).every((child) => isW(child, "rPr"))) {
        parent = run.parentNode;
        remove(run);
      }
      pruneEmptyWrappers(parent, null);
      changed = true;
    }
  }
  return changed;
}
