/**
 * 段落级批注修订信息：run 的修订 / 删除文字 / 批注 / 格式修订，段落标记修订与段落格式修订。
 * 只依赖段落 XML；传入 review 上下文（docx-review.mjs）时再登记文档级修订列表与批注定位。
 */
import { balancedNodeXml, pairedNodesXml, stripPropertyRevisions } from "./docx-xml.mjs";
import { formatChangeOf } from "./docx-review-format.mjs";
import { deletedTextOf, finalRunText, revisionMeta, revisionWrappers, runRevisionAt } from "./docx-review-scan.mjs";

const MARK_REVISION_RE = /<w:(ins|del|moveFrom|moveTo)(?=[\s/>])[^>]*>/;
const MARK_KIND = { ins: "markIns", del: "markDel", moveFrom: "markMoveFrom", moveTo: "markMoveTo" };

/** 包裹元素 → 模型里的修订对象 { kind, id, author, date, moveName? }。 */
function runRevision(wrapper, absStart, ctx) {
  const out = { kind: wrapper.kind, ...revisionMeta(wrapper.open) };
  const moveName = ctx?.moveNameAt(wrapper.kind, absStart + wrapper.start);
  if (moveName) out.moveName = moveName;
  return out;
}

function runInfo(match, index, wrappers, absStart, ctx) {
  const rev = runRevisionAt(wrappers, match.index);
  const extra = {};
  const removed = Boolean(rev?.removed);
  if (rev) extra.revision = runRevision(rev.primary, absStart, ctx);
  if (rev?.parent) extra.parentRevision = runRevision(rev.parent, absStart, ctx);
  if (removed) extra.deletedText = deletedTextOf(match[0]);
  const start = absStart + match.index;
  const end = start + match[0].length;
  const commentIds = ctx?.commentIdsFor(start, end);
  if (commentIds) extra.commentIds = commentIds;
  const formatChange = formatChangeOf(balancedNodeXml(match[0], "rPr"), "rPr");
  if (formatChange) extra.formatChange = formatChange;
  return { id: `r${index}`, start, end, text: finalRunText(match[0], removed), extra };
}

/**
 * 段落标记（w:pPr/w:rPr）上的 ins / del / moveFrom / moveTo；修订前旧标记格式里的不算。
 * 段落标记在段末：move 区间按 `</w:p>` 所在位置查。
 */
function markRevisionOf(markRPr, absEnd, ctx) {
  const m = stripPropertyRevisions(markRPr).match(MARK_REVISION_RE);
  if (!m) return undefined;
  return runRevision({ kind: m[1], start: -1, open: m[0] }, absEnd, ctx);
}

function paragraphFields(rawPPr, absEnd, ctx) {
  const markRPr = balancedNodeXml(rawPPr, "rPr");
  const fields = {};
  const markRevision = markRevisionOf(markRPr, absEnd, ctx);
  if (markRevision) fields.markRevision = markRevision;
  const formatChange = formatChangeOf(rawPPr, "pPr");
  if (formatChange) fields.formatChange = formatChange;
  const markFormatChange = formatChangeOf(markRPr, "rPr");
  if (markFormatChange) fields.markFormatChange = markFormatChange;
  return fields;
}

function registerRevisions(ctx, where, wrappers, runs, fields, rawPPr) {
  const { absStart, absEnd } = where;
  const at = { blockId: where.blockId, paragraphId: where.id };
  for (const w of wrappers) {
    const inside = runs.filter((run) => run.start >= absStart + w.start && run.end <= absStart + w.end);
    if (inside.length === 0) continue;
    const { kind, ...meta } = runRevision(w, absStart, ctx);
    const text = inside.map((run) => run.text || run.extra.deletedText || "").join("");
    ctx.addRevision(absStart + w.start, { ...meta, kind, ...at, runIds: inside.map((run) => run.id), text });
  }
  for (const run of runs) {
    const change = run.extra.formatChange;
    if (change) ctx.addRevision(run.start, { ...revisionOf(change), kind: "runFormat", ...at, runIds: [run.id], formatChange: change });
  }
  if (fields.formatChange) {
    ctx.addRevision(absStart, { ...revisionOf(fields.formatChange), kind: "paragraphFormat", ...at, formatChange: fields.formatChange });
  }
  if (fields.markRevision) {
    const { kind, ...meta } = fields.markRevision;
    ctx.addRevision(absEnd, { ...meta, kind: MARK_KIND[kind], ...at });
  }
  if (fields.markFormatChange) {
    const change = fields.markFormatChange;
    ctx.addRevision(absEnd, { ...revisionOf(change), kind: "markFormat", ...at, formatChange: change });
  }
  const sectPr = pairedNodesXml(rawPPr, "sectPr")[0];
  const sectionChange = sectPr ? formatChangeOf(sectPr.xml, "sectPr") : undefined;
  if (sectionChange) {
    ctx.addRevision(absEnd, {
      ...revisionOf(sectionChange),
      kind: "sectionFormat",
      ...at,
      sectionIndex: ctx.sectionIndexAt(absStart),
      formatChange: sectionChange,
    });
  }
}

function revisionOf(change) {
  return { id: change.id, author: change.author, date: change.date };
}

/**
 * runMatches：段落里 `nodes(pXml, "r")` 的结果（run id 即其下标 r<n>）。
 * where：{ id, blockId, absStart }，absStart 是段落在 document.xml 里的偏移（定位批注 / move 区间用）。
 * 返回 { runs: [{ text, extra }], fields }：text 为最终版文字，extra / fields 只含出现了的可选字段。
 */
export function reviewParagraph(pXml, runMatches, where = {}, ctx = null) {
  const absStart = where.absStart ?? 0;
  const absEnd = absStart + pXml.length;
  const wrappers = revisionWrappers(pXml);
  const runs = runMatches.map((m, index) => runInfo(m, index, wrappers, absStart, ctx));
  const rawPPr = balancedNodeXml(pXml, "pPr");
  const fields = paragraphFields(rawPPr, absEnd, ctx);
  if (ctx) {
    const full = { ...where, absStart, absEnd };
    ctx.addParagraph({ id: where.id, blockId: where.blockId, start: absStart, end: absEnd, runs });
    registerRevisions(ctx, full, wrappers, runs, fields, rawPPr);
  }
  return { runs, fields };
}
