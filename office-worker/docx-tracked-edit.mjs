/**
 * 修订模式下按段落改文字（docx_replace_paragraph_text + tracked: { author, date? }）。
 *
 * 文本口径与非修订路径一致（最终版视图，docx-run-units.mjs 复用 paragraphUnits）；新旧文本取公共前后缀，
 * 中间删掉的写成 w:del（w:delText，保留原 rPr），新打的字写成 w:ins。规则：
 * - 删的字在同一作者自己的 w:ins 里：直接删掉，不生成 w:del；
 * - 删的字在别人的 w:ins 里：w:del 嵌在那层 w:ins 里（Word 的写法）；
 * - 在别人的 w:ins（或 w:moveTo）里打字：把那层包裹在插入点一分为二（右半换新 w:id），新 w:ins 放在中间，
 *   不并进别人的修订；在自己的 w:ins 里打字直接并进去；
 * - 改动区间压到不可编辑 run（域结果等）：整段覆盖时整 run 标删除，只压到一部分时拒绝（OFFICE_OP_INVALID）。
 */
import { commonPrefix, commonSuffix } from "./run-text-diff.mjs";
import { closestW, createW, insertAfter, isEmptyElement, isW, remove, setWAttr, wAttr } from "./docx-dom.mjs";
import { buildRun, markTemplate, renameTextElements, runUnits, splitUnits } from "./docx-run-units.mjs";
import { paragraphSpan } from "./docx-review-locate.mjs";
import { revisionStamp } from "./docx-review-session.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const INSERT_WRAPPERS = new Set(["ins", "moveTo"]);
const RUN_WRAPPERS = new Set(["ins", "del", "moveFrom", "moveTo"]);

function isOwnInsertion(wrapper, stamp) {
  return isW(wrapper, "ins") && wAttr(wrapper, "author") === stamp.author;
}

/** 删光内容后留下的空修订包裹一并去掉（到段落为止）。 */
export function pruneEmptyWrappers(node, stop) {
  let cur = node;
  while (cur && cur !== stop && isW(cur, RUN_WRAPPERS) && isEmptyElement(cur)) {
    const parent = cur.parentNode;
    remove(cur);
    cur = parent;
  }
}

export function checkEditable(units, a, b) {
  const blocked = units.find((u) => !u.editable && u.text && ((u.s < a && a < u.e) || (u.s < b && b < u.e)));
  if (blocked) {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_INVALID,
      "tracked edit would split a non-editable run (field result, symbol, etc.); change the whole run or edit elsewhere",
    );
  }
}

/** 新字放哪：有删除时放在被删部分之后、格式取被删的第一段；否则并入左（其次右）邻 run；都没有时段末。 */
export function insertionPoint(units, deleted, a) {
  if (deleted.length > 0) return { ref: deleted.at(-1).el, after: true, template: deleted[0].el };
  const left = units.findLast((u) => u.editable && u.e === a && u.s < a);
  if (left) return { ref: left.el, after: true, template: left.el };
  const right = units.find((u) => u.editable && u.s === a && u.e > a);
  if (right) return { ref: right.el, after: false, template: right.el };
  const next = units.find((u) => u.s >= a && u.text.length > 0);
  return { ref: next?.el ?? null, after: false, template: units.find((u) => u.editable)?.el ?? null };
}

function place(node, point, pEl) {
  if (!point.ref) pEl.appendChild(node);
  else if (point.after) insertAfter(node, point.ref);
  else point.ref.parentNode.insertBefore(node, point.ref);
}

/**
 * 在 ref（owner 的后代）之前 / 之后把 owner 一分为二，右半插在 owner 后面并换新 w:id；返回 { left, right }，
 * 右半为空时 right 为 null。新内容插在 left 与 right 之间（left 之后）。
 */
function splitWrapper(owner, ref, after, ids) {
  let level = ref.parentNode;
  let moving = after ? ref.nextSibling : ref;
  let carried = null;
  for (;;) {
    const clone = level.cloneNode(false);
    if (carried) clone.appendChild(carried);
    while (moving) {
      const next = moving.nextSibling;
      clone.appendChild(moving);
      moving = next;
    }
    if (level === owner) {
      if (isEmptyElement(clone)) return { left: owner, right: null };
      setWAttr(clone, "id", ids.next());
      insertAfter(clone, owner);
      return { left: owner, right: clone };
    }
    carried = isEmptyElement(clone) ? null : clone;
    moving = level.nextSibling;
    level = level.parentNode;
  }
}

/** point：{ ref, after, template }（见 insertionPoint）；跨段替换（docx-range-tracked.mjs）复用。 */
export function insertTracked(ctx, pEl, point, text, stamp) {
  const { doc, ids } = ctx;
  const run = buildRun(doc, point.template ?? markTemplate(doc, pEl), text, { stripHistory: true });
  const owner = point.ref ? closestW(point.ref, INSERT_WRAPPERS, pEl) : null;
  if (owner && isOwnInsertion(owner, stamp)) {
    place(run, point, pEl);
    return;
  }
  const wrapper = createW(doc, "ins", { id: ids.next(), author: stamp.author, date: stamp.date });
  wrapper.appendChild(run);
  if (!owner) {
    place(wrapper, point, pEl);
    return;
  }
  const originalId = wAttr(owner, "id");
  const { left, right } = splitWrapper(owner, point.ref, point.after, ids);
  insertAfter(wrapper, left);
  if (isEmptyElement(left)) {
    remove(left);
    if (right) setWAttr(right, "id", originalId);
  }
}

export function deleteTracked(ctx, pEl, deleted, stamp) {
  const { doc, ids } = ctx;
  let previous = null;
  for (const unit of deleted) {
    const owner = closestW(unit.el, INSERT_WRAPPERS, pEl);
    if (owner && isOwnInsertion(owner, stamp)) {
      const parent = unit.el.parentNode;
      remove(unit.el);
      pruneEmptyWrappers(parent, pEl);
      continue;
    }
    renameTextElements(doc, unit.el, { t: "delText", instrText: "delInstrText" });
    if (previous && previous.nextSibling === unit.el) {
      previous.appendChild(unit.el);
      continue;
    }
    const del = createW(doc, "del", { id: ids.next(), author: stamp.author, date: stamp.date });
    unit.el.parentNode.insertBefore(del, unit.el);
    del.appendChild(unit.el);
    previous = del;
  }
}

/** ctx：{ doc, docXml, locate, scan, ids }。返回是否有改动。 */
export function trackedReplaceParagraphText(ctx, op) {
  const stamp = revisionStamp(op.tracked, "tracked");
  const span = paragraphSpan(ctx.scan, op.paragraph_id);
  const pEl = ctx.locate(span.start);
  if (!isW(pEl, "p")) throw new Error(`paragraph ${op.paragraph_id} not found in document DOM`);
  let units = runUnits(ctx, span);
  const oldText = units.map((u) => u.text).join("");
  const next = String(op.text ?? "");
  if (oldText === next) return false;
  const a = commonPrefix(oldText, next);
  const b = oldText.length - commonSuffix(oldText, next, a);
  const inserted = next.slice(a, next.length - (oldText.length - b));
  checkEditable(units, a, b);
  units = splitUnits(ctx.doc, units, [a, b], ctx.ids);
  const deleted = units.filter((u) => u.text.length > 0 && u.s >= a && u.e <= b);
  if (inserted) insertTracked(ctx, pEl, insertionPoint(units, deleted, a), inserted, stamp);
  if (deleted.length > 0) deleteTracked(ctx, pEl, deleted, stamp);
  return true;
}
