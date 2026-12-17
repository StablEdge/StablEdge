/**
 * 跨段替换 docx_replace_range：把 start…end 之间的内容换成 paragraphs（每项一段纯文本）。
 * 带 tracked 时写成修订（docx-range-tracked.mjs），否则直接改（本文件）。两种写法都先过编辑保护检查。
 *
 * 直接改：
 * - 区间内的整段、整表、浮动对象、分节符随区间删掉；首尾两段合并，合并后的段落用末段的段落格式
 *   （留下的是末段的段落标记）；
 * - 新文字的字符格式取被删的第一个字（没删字时取前一个字，再其次后一个字，都没有时取末段的段落标记格式）；
 * - paragraphs 多于一项时，多出的段落照末段的段落格式新建（不带分节符、修订；文档在用 w14:paraId 时
 *   发新号，否则不写）；
 * - 区间里有修订或批注锚点时整批拒绝（OFFICE_OP_INVALID）：修订模式关时不能冲掉别人的修订；
 * - 书签 / 权限区间两端都在区间里的随区间删掉，只有一端在里面的挪到合并点保留。
 */
import { isW, remove, wChild, wDescendants } from "./docx-dom.mjs";
import { buildRun, markTemplate } from "./docx-run-units.mjs";
import { assertEditAllowed } from "./docx-protection.mjs";
import {
  contentBefore,
  cutRange,
  elementsBetween,
  invalid,
  isNoop,
  prepareRange,
} from "./docx-range-common.mjs";
import { paraIdAllocatorOf, paragraphLike } from "./docx-range-paragraph.mjs";
import { trackedReplaceRange } from "./docx-range-tracked.mjs";

const BLOCKING_TAGS = [
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "rPrChange",
  "pPrChange",
  "tblPrChange",
  "trPrChange",
  "tcPrChange",
  "sectPrChange",
  "cellIns",
  "cellDel",
  "cellMerge",
  "commentRangeStart",
  "commentRangeEnd",
  "commentReference",
  "moveFromRangeStart",
  "moveToRangeStart",
];
const BLOCKING = new Set(BLOCKING_TAGS);
/** 成对的区间标记：起止标签按 w:id 配对。 */
const PAIRED_MARKERS = Object.freeze({ bookmarkStart: "bookmark", bookmarkEnd: "bookmark", permStart: "perm", permEnd: "perm" });
const PAIRED = new Set(Object.keys(PAIRED_MARKERS));
const MARK_REVISIONS = new Set(["ins", "del", "moveFrom", "moveTo", "rPrChange"]);

function selfAndDescendants(node, locals) {
  const out = isW(node, locals) ? [node] : [];
  for (const local of locals) out.push(...wDescendants(node, local));
  return out;
}

function assertNoReviewMarks(region, range) {
  if (region.some((node) => selfAndDescendants(node, BLOCKING).length > 0)) {
    throw invalid("the range contains tracked changes or comments; turn on track changes or edit around them");
  }
  if (range.same) return;
  const pPr = wChild(range.S, "pPr");
  const markRPr = wChild(pPr, "rPr");
  const markRevision = markRPr && [...MARK_REVISIONS].some((local) => wChild(markRPr, local));
  if (wChild(pPr, "pPrChange") || markRevision) {
    throw invalid("the first paragraph has a tracked paragraph change; turn on track changes or edit around it");
  }
}

/** 两端都在区间里的书签 / 权限区间随区间删掉；只有一端在里面的先摘出来，返回待挪的标记。 */
function detachOrphanMarkers(region) {
  const found = region.flatMap((node) => selfAndDescendants(node, PAIRED));
  const count = new Map();
  const key = (el) => `${PAIRED_MARKERS[el.localName]}:${el.getAttributeNS(el.namespaceURI, "id")}`;
  for (const el of found) count.set(key(el), (count.get(key(el)) ?? 0) + 1);
  const orphans = found.filter((el) => count.get(key(el)) === 1);
  for (const el of orphans) remove(el);
  return orphans;
}

/** 新文字的格式模板：被删的第一个字 → 前一个字 → 后一个字 → 末段段落标记。 */
function pickTemplate(doc, range) {
  const { sUnits, eUnits, startIdx, endIdx, same } = range;
  const text = (u) => u.editable && u.text.length > 0;
  const deleted = same
    ? sUnits.slice(startIdx, endIdx)
    : [...sUnits.slice(startIdx), ...range.middleParagraphs.flatMap((m) => m.units), ...eUnits.slice(0, endIdx)];
  const found =
    deleted.find(text) ?? sUnits.slice(0, startIdx).findLast(text) ?? eUnits.slice(endIdx).find(text);
  return found?.el ?? markTemplate(doc, range.E);
}

function insertAll(parent, nodes, ref) {
  for (const node of nodes) parent.insertBefore(node, ref);
}

function directReplaceRange(ctx, op, freshId) {
  const range = prepareRange(ctx, op);
  if (isNoop(range)) return false;
  const { doc } = ctx;
  const { S, E, same, texts } = range;
  const template = pickTemplate(doc, range);
  const { startCut, endCut } = cutRange(ctx, range);
  const region = same
    ? elementsBetween(startCut, endCut)
    : [...elementsBetween(startCut, null), ...range.middle, ...contentBefore(E, endCut)];
  assertNoReviewMarks(region, range);
  const orphans = detachOrphanMarkers(region);
  for (const node of region) remove(node);
  const runOf = (text) => (text ? [buildRun(doc, template, text, { stripHistory: true })] : []);
  const head = same ? contentBefore(E, endCut) : contentBefore(S, null);
  if (texts.length === 1) {
    insertAll(E, [...head, ...orphans, ...runOf(texts[0])], endCut);
  } else {
    const first = paragraphLike(doc, E, freshId);
    insertAll(first, [...head, ...orphans, ...runOf(texts[0])], null);
    E.parentNode.insertBefore(first, E);
    for (const text of texts.slice(1, -1)) {
      const p = paragraphLike(doc, E, freshId);
      insertAll(p, runOf(text), null);
      E.parentNode.insertBefore(p, E);
    }
    insertAll(E, runOf(texts.at(-1)), endCut);
  }
  if (!same) remove(S);
  return true;
}

/** HANDLERS 入口：ctx 见 docx-review-write.mjs。返回是否有改动。 */
export async function replaceRange(ctx, op) {
  const tracked = op.tracked !== undefined && op.tracked !== null;
  await assertEditAllowed(ctx.session, { tracked });
  // 只有拆出新段落时才要发 paraId；发号器要扫整个包，用不到就不建。
  const freshId = Array.isArray(op.paragraphs) && op.paragraphs.length > 1 ? await paraIdAllocatorOf(ctx) : null;
  return tracked ? trackedReplaceRange(ctx, op, freshId) : directReplaceRange(ctx, op, freshId);
}
