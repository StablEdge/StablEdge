/**
 * docx 批注与修订的只读模型（inspect 用）。一次 inspect 建一个上下文：段落 / 表格解析时登记，最后汇总成
 * 文档级 comments / revisions / people。所有新增字段都是可选的，只在文档里真有批注 / 修订时出现；
 * 没有批注修订的老文档 inspect 输出与改动前完全一致（cell.paragraphs 除外，见 docx-table.mjs）。
 *
 * 文本口径：正文 text（段落 text、run text、单元格 text，编辑用）= 「最终版」视图下的文字——
 *   含 w:ins、w:moveTo，不含 w:del、w:moveFrom（它们的文字在 run.deletedText）。与编辑路径
 *   docx-run-text.mjs 共用 docx-review-scan.mjs 的判定，保证 inspect 的 text 就是写入路径读到的 text。
 *   段落标记被删除（markRevision.kind = del）时最终版会与下一段合并，但模型仍按 XML 段落各自给 text。
 *
 * 字段一览（Rust 侧类型见 src-tauri/src/office_worker/docx_review_types.rs）：
 * - run：revision { kind: ins|del|moveFrom|moveTo, id, author, date, moveName? }、parentRevision（嵌套时外面那层，
 *   如 ins 里套 del）、deletedText、commentIds、formatChange（rPrChange）。
 * - 段落（正文与单元格段落同构）：markRevision（段落标记 ins/del/moveFrom/moveTo）、formatChange（pPrChange）、
 *   markFormatChange（段落标记 rPrChange）。
 * - 表格：formatChange（tblPrChange）；行：revision { kind: ins|del }、formatChange（trPrChange）；
 *   单元格：paragraphs（id `<单元格 id>-p<n>`）、revision { kind: cellIns|cellDel|cellMerge, vMerge?, vMergeOrig? }、formatChange。
 * - 文档：comments、revisions（文档顺序，供上一条 / 下一条与接受拒绝定位）、people。
 */
import { attr, pairedNodesXml, unescapeXml } from "./docx-xml.mjs";
import { formatChangeOf } from "./docx-review-format.mjs";
import { parseComments, parsePeople } from "./docx-review-comments.mjs";

const COMMENT_MARK_RE = /<w:(commentRangeStart|commentRangeEnd|commentReference)\b[^>]*>/g;
const MOVE_MARK_RE = /<w:(moveFrom|moveTo)Range(Start|End)\b[^>]*>/g;

function commentMarks(docXml) {
  const marks = new Map();
  for (const m of docXml.matchAll(COMMENT_MARK_RE)) {
    const id = attr(m[0], "id");
    const mark = marks.get(id) ?? {};
    const key = { commentRangeStart: "start", commentRangeEnd: "end", commentReference: "reference" }[m[1]];
    if (mark[key] === undefined) mark[key] = m.index;
    marks.set(id, mark);
  }
  return marks;
}

function moveRanges(docXml) {
  const open = new Map();
  const ranges = [];
  for (const m of docXml.matchAll(MOVE_MARK_RE)) {
    const key = `${m[1]}:${attr(m[0], "id")}`;
    if (m[2] === "Start") {
      const range = { kind: m[1], name: unescapeXml(attr(m[0], "name")), start: m.index, end: Infinity };
      open.set(key, range);
      ranges.push(range);
    } else if (open.has(key)) {
      open.get(key).end = m.index;
      open.delete(key);
    }
  }
  return ranges;
}

/** 批注覆盖的文档区间 [start, end]：没有 commentRangeEnd 时到 commentReference 为止。 */
function commentSpans(marks) {
  const spans = [];
  for (const [id, mark] of marks) {
    const start = mark.start ?? mark.reference;
    const end = mark.end ?? mark.reference ?? mark.start;
    if (start !== undefined) spans.push({ id, start, end });
  }
  return spans.sort((a, b) => a.start - b.start);
}

function positionIn(paragraph, pos, side) {
  let offset = 0;
  let runId = null;
  for (const run of paragraph.runs) {
    if (run.end <= pos) {
      offset += run.text.length;
      if (side !== "start") runId = run.id;
    } else if (side === "reference" && run.start <= pos) {
      return { blockId: paragraph.blockId, paragraphId: paragraph.id, runId: run.id, offset };
    } else if (side === "start" && runId === null) runId = run.id;
  }
  return { blockId: paragraph.blockId, paragraphId: paragraph.id, runId, offset };
}

/** 文档偏移 → { blockId, paragraphId, runId, offset }；offset 是该段最终版 text 里的字符偏移（UTF-16）。 */
function positionAt(paragraphs, pos, side) {
  if (pos === undefined) return null;
  const inside = paragraphs.find((p) => p.start <= pos && pos < p.end);
  if (inside) return positionIn(inside, pos, side);
  if (side === "start") {
    const next = paragraphs.find((p) => p.start >= pos);
    return next ? positionIn(next, next.start, side) : null;
  }
  const prev = paragraphs.findLast((p) => p.end <= pos);
  return prev ? positionIn(prev, prev.end, side) : null;
}

function withoutEmpty(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
}

export function createReviewContext(docXml) {
  const marks = commentMarks(docXml);
  const spans = commentSpans(marks);
  const moves = moveRanges(docXml);
  const sectPrs = pairedNodesXml(docXml, "sectPr");
  const paragraphs = [];
  const revisions = [];
  return {
    /** move 区间名（moveFromRangeStart / moveToRangeStart 的 w:name），用来配对同一次移动的两端。 */
    moveNameAt(kind, pos) {
      return moves.find((r) => r.kind === kind && r.start <= pos && pos <= r.end)?.name || undefined;
    },
    /** run [start, end) 落在哪些批注区间里；没有返回 undefined。 */
    commentIdsFor(start, end) {
      if (spans.length === 0) return undefined;
      const ids = spans.filter((s) => s.start <= start && end <= s.end).map((s) => s.id);
      return ids.length > 0 ? ids : undefined;
    },
    sectionIndexAt(pos) {
      return sectPrs.filter((s) => s.index < pos).length;
    },
    addParagraph(entry) {
      paragraphs.push(entry);
    },
    addRevision(pos, entry) {
      revisions.push({ pos, order: revisions.length, entry });
    },
    /** parts：{ commentsXml, extendedXml, idsXml, peopleXml }。返回只含非空项的 { comments?, revisions?, people? }。 */
    finish(parts = {}) {
      paragraphs.sort((a, b) => a.start - b.start);
      const body = sectPrs.at(-1);
      const bodyChange = body && !paragraphs.some((p) => p.start <= body.index && body.index < p.end)
        ? formatChangeOf(body.xml, "sectPr")
        : undefined;
      if (bodyChange) {
        const { id, author, date } = bodyChange;
        this.addRevision(body.index, { id, author, date, kind: "sectionFormat", blockId: null, sectionIndex: this.sectionIndexAt(body.index), formatChange: bodyChange });
      }
      const out = {};
      const comments = parseComments(parts).map((comment) => {
        const mark = marks.get(comment.id);
        const span = spans.find((s) => s.id === comment.id);
        if (!span) return { ...comment, anchor: null };
        const anchor = { start: positionAt(paragraphs, span.start, "start"), end: positionAt(paragraphs, span.end, "end") };
        if (mark.reference !== undefined) anchor.reference = positionAt(paragraphs, mark.reference, "reference");
        return { ...comment, anchor: anchor.start && anchor.end ? anchor : null };
      });
      if (comments.length > 0) out.comments = comments;
      const ordered = revisions.sort((a, b) => a.pos - b.pos || a.order - b.order);
      if (ordered.length > 0) out.revisions = ordered.map((r, index) => withoutEmpty({ key: `rev${index}`, ...r.entry }));
      const people = parsePeople(parts.peopleXml);
      if (people.length > 0) out.people = people;
      return out;
    },
  };
}
