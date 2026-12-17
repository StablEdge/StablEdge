/**
 * 跨段替换的修订写法（docx_replace_range + tracked: { author, date? }）。
 *
 * - 区间里的字写成 w:del（同一作者自己插入的字直接删掉，规则同 docx-tracked-edit.mjs）；
 * - 被删掉的段落标记（首段、中间各段）在 pPr/rPr 里加 w:del；已被删的不重复标；
 * - 新文字写成 w:ins，放在末段被删部分之后；paragraphs 多于一项时把末段在该处一分为二，
 *   新段落（照末段的段落格式）的段落标记带 w:ins，拒绝全部修订即还原；
 * - 区间里有表格、分节符（被删的段落标记带 sectPr）或浮动对象时拒绝（OFFICE_OP_INVALID）：
 *   这些结构的修订写法 0.4.5 不做。
 * 已知限制：首段标记本来就是同一作者插入的，仍只加 w:del，不像 Word 那样直接去掉。
 */
import { closestW, createW, insertAfter, isW, wChild } from "./docx-dom.mjs";
import { revisionStamp } from "./docx-review-session.mjs";
import { deleteTracked, insertTracked, insertionPoint } from "./docx-tracked-edit.mjs";
import {
  contentBefore,
  cutRange,
  firstContent,
  invalid,
  isAlreadyDeleted,
  isNoop,
  prepareRange,
} from "./docx-range-common.mjs";
import { ensureMarkRPr, paragraphLike } from "./docx-range-paragraph.mjs";

const VML_ABSOLUTE_RE = /position\s*:\s*absolute/i;
const ANCHOR_LOCAL = "anchor";
const TEXTBOX_LOCAL = "txbxContent";
const DELETED_MARKS = new Set(["del", "moveFrom"]);

function isFloating(el) {
  for (const node of Array.from(el.getElementsByTagName("*"))) {
    if (node.localName === ANCHOR_LOCAL || node.localName === TEXTBOX_LOCAL) return true;
    if (VML_ABSOLUTE_RE.test(node.getAttribute?.("style") ?? "")) return true;
  }
  return false;
}

function hasSectionBreak(pEl) {
  return wChild(wChild(pEl, "pPr"), "sectPr") !== null;
}

/** 每段要删的单元：[{ pEl, units }]（不含已在删除修订里的）。 */
function deletedGroups(range) {
  const { S, E, same, sUnits, eUnits, startIdx, endIdx } = range;
  const groups = same
    ? [{ pEl: S, units: sUnits.slice(startIdx, endIdx) }]
    : [
        { pEl: S, units: sUnits.slice(startIdx) },
        ...range.middleParagraphs,
        { pEl: E, units: eUnits.slice(0, endIdx) },
      ];
  return groups.map((g) => ({ pEl: g.pEl, units: g.units.filter((u) => !isAlreadyDeleted(u)) }));
}

function assertTrackable(range, groups) {
  if (range.middle.some((el) => isW(el, "tbl"))) throw invalid("tracked edit cannot delete a table; select around it or turn off track changes");
  const marks = range.same ? [] : [range.S, ...range.middleParagraphs.map((m) => m.pEl)];
  if (marks.some(hasSectionBreak)) throw invalid("tracked edit cannot delete a section break; turn off track changes to merge sections");
  if (groups.some((g) => g.units.some((u) => isFloating(u.el)))) {
    throw invalid("tracked edit cannot delete a floating object or text box; turn off track changes to delete it");
  }
}

function markParagraph(doc, pEl, kind, stamp, ids) {
  const rPr = ensureMarkRPr(doc, pEl);
  if (kind === "del" && [...DELETED_MARKS].some((local) => wChild(rPr, local))) return;
  const mark = createW(doc, kind, { id: ids.next(), author: stamp.author, date: stamp.date });
  const ins = kind === "del" ? wChild(rPr, "ins") : null;
  if (ins) insertAfter(mark, ins);
  else rPr.insertBefore(mark, rPr.firstChild);
}

/** 一段：只在末段被删部分之后插入。 */
function insertSingle(ctx, range, groups, template, text, stamp) {
  if (!text) return;
  const eDeleted = groups.at(-1).units.filter((u) => u.text.length > 0);
  const offset = range.same ? range.a : range.b;
  const point = insertionPoint(range.eUnits, eDeleted, offset);
  insertTracked(ctx, range.E, { ...point, template: template ?? point.template }, text, stamp);
}

/** 多段：末段在被删部分之后一分为二，前半段末尾接第一段新文字，中间各段整段新插，后半段开头接最后一段新文字。 */
function insertSplit(ctx, range, template, texts, stamp, freshId) {
  const { doc, ids } = ctx;
  const { E } = range;
  const { endCut } = cutRange(ctx, range);
  const appendText = (pEl, text, ref) => {
    if (text) insertTracked(ctx, pEl, { ref, after: false, template }, text, stamp);
  };
  const first = paragraphLike(doc, E, freshId);
  for (const node of contentBefore(E, endCut)) first.appendChild(node);
  E.parentNode.insertBefore(first, E);
  appendText(first, texts[0], null);
  markParagraph(doc, first, "ins", stamp, ids);
  for (const text of texts.slice(1, -1)) {
    const p = paragraphLike(doc, E, freshId);
    E.parentNode.insertBefore(p, E);
    appendText(p, text, null);
    markParagraph(doc, p, "ins", stamp, ids);
  }
  appendText(E, texts.at(-1), firstContent(E));
}

/** freshId：新段落的 paraId 发号器（见 paragraphLike），没有时新段落不写 paraId。 */
export function trackedReplaceRange(ctx, op, freshId = null) {
  const stamp = revisionStamp(op.tracked, "tracked");
  const range = prepareRange(ctx, op);
  if (isNoop(range)) return false;
  const groups = deletedGroups(range);
  assertTrackable(range, groups);
  const template = groups.flatMap((g) => g.units).find((u) => u.editable && u.text.length > 0)?.el ?? null;
  if (range.texts.length === 1) insertSingle(ctx, range, groups, template, range.texts[0], stamp);
  else insertSplit(ctx, range, template, range.texts, stamp, freshId);
  for (const group of groups) {
    if (group.units.length === 0) continue;
    const pEl = closestW(group.units[0].el, "p") ?? group.pEl;
    deleteTracked(ctx, pEl, group.units, stamp);
  }
  if (!range.same) {
    for (const pEl of [range.S, ...range.middleParagraphs.map((m) => m.pEl)]) markParagraph(ctx.doc, pEl, "del", stamp, ctx.ids);
  }
  return true;
}
