import type {
  DocxBlock,
  DocxComment,
  DocxInspectResult,
  DocxPerson,
  DocxRun,
  DocxRunRevision,
  DocxRunRevisionKind,
  DocxTableCell,
  DocxTableRow,
} from "../../../../generated/commands";
import {
  DOCX_CHANGED_LINES,
  DOCX_REVIEW_AUTHOR_COLORS,
  DOCX_REVIEW_VIEW,
  type DocxReviewView,
} from "../../constants";

/**
 * 批注与修订的纯展示逻辑（无 React）：视图下 run 显示什么、作者配色、批注串、编辑锁定。
 * 文本口径沿用 office-worker/docx-review.mjs：run.text 是最终版，被删文字在 run.deletedText。
 */

export type DocxParagraphModel = Extract<DocxBlock, { kind: "paragraph" }>;

const INSERT_KINDS: ReadonlySet<DocxRunRevisionKind> = new Set(["ins", "moveTo"]);
const DELETE_KINDS: ReadonlySet<DocxRunRevisionKind> = new Set(["del", "moveFrom"]);
const MOVE_KINDS: ReadonlySet<DocxRunRevisionKind> = new Set(["moveFrom", "moveTo"]);

/** 嵌套修订（如 ins 里套 del）任一层属于 kinds 即返回那一层。 */
function layerOf(run: DocxRun, kinds: ReadonlySet<DocxRunRevisionKind>): DocxRunRevision | null {
  if (run.revision && kinds.has(run.revision.kind)) return run.revision;
  if (run.parentRevision && kinds.has(run.parentRevision.kind)) return run.parentRevision;
  return null;
}

export interface RunReviewDisplay {
  /** 正文部分（最终版口径的子集；原始版下插入的文字为空）。 */
  text: string;
  /** 带标记视图下要按插入 / 移入装饰的那层修订。 */
  insertion: DocxRunRevision | null;
  /** 要显示的被删文字（带标记、原始版）；最终版为 null。 */
  deletedText: string | null;
  /** 带标记视图下要按删除 / 移出装饰的那层修订；原始版按普通文字显示时为 null。 */
  deletion: DocxRunRevision | null;
}

/** run 所在的删除 / 移出修订（嵌套时任一层）；没有为 null。 */
export function runDeletionOf(run: DocxRun): DocxRunRevision | null {
  return layerOf(run, DELETE_KINDS);
}

/**
 * 气泡模式的带标记视图（WPS「在批注框中显示修订内容」）：正文与最终状态同版式，
 * 插入的文字照常装饰，被删文字不进行内（在批注栏的修订气泡里，见 docxRevisionBalloons）。
 */
export function runBalloonDisplay(run: DocxRun): RunReviewDisplay {
  return {
    text: run.text,
    insertion: layerOf(run, INSERT_KINDS),
    deletedText: null,
    deletion: null,
  };
}

export function runReviewDisplay(run: DocxRun, view: DocxReviewView): RunReviewDisplay {
  const insertion = layerOf(run, INSERT_KINDS);
  const deletion = layerOf(run, DELETE_KINDS);
  const deletedText = run.deletedText ? run.deletedText : null;
  if (view === DOCX_REVIEW_VIEW.FINAL) {
    return { text: run.text, insertion: null, deletedText: null, deletion: null };
  }
  if (view === DOCX_REVIEW_VIEW.ORIGINAL) {
    // 原始版：凡带插入层（含「先插入后删除」）的文字都不存在于原文。
    if (insertion) return { text: "", insertion: null, deletedText: null, deletion: null };
    return { text: run.text, insertion: null, deletedText, deletion: null };
  }
  return { text: run.text, insertion, deletedText, deletion: deletedText ? deletion : null };
}

/** 该视图下段落是否有任何可见文字（全空时渲染空段占位）。 */
export function paragraphHasVisibleText(runs: DocxRun[], view: DocxReviewView): boolean {
  return runs.some((run) => {
    const display = runReviewDisplay(run, view);
    return display.text.length > 0 || (display.deletedText?.length ?? 0) > 0;
  });
}

function hasContentRevision(run: DocxRun): boolean {
  return Boolean(run.deletedText || layerOf(run, INSERT_KINDS) || layerOf(run, DELETE_KINDS));
}

/**
 * 行高按东亚 / 西文规则取比例时依据的文字（见 docxLayout.isEastAsianLine）。
 * finalText 是最终版口径；带标记 / 原始版下被删文字会显示、插入文字可能隐藏，
 * 要按该视图实际显示的文字判断，否则如「西文改中文」的段落在带标记视图下行高取错。
 */
export function lineScriptText(runs: DocxRun[], finalText: string, view: DocxReviewView): string {
  if (view === DOCX_REVIEW_VIEW.FINAL || !runs.some(hasContentRevision)) return finalText;
  return runs
    .map((run) => {
      const display = runReviewDisplay(run, view);
      return display.text + (display.deletedText ?? "");
    })
    .join("");
}

/** 单元格版 lineScriptText：按 cell.paragraphs 的 run 判断，没有段落时就是 cell.text。 */
export function cellLineScriptText(cell: DocxTableCell, view: DocxReviewView): string {
  const runs = (cell.paragraphs ?? []).flatMap((block) =>
    block.kind === "paragraph" ? block.runs : [],
  );
  return lineScriptText(runs, cell.text, view);
}

export function isMoveRevision(revision: DocxRunRevision): boolean {
  return MOVE_KINDS.has(revision.kind);
}

/** FNV-1a 32 位：没排进出现顺序的作者按名字取色，同一个名字总落到同一色。 */
function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export type AuthorColorOf = (author: string | null | undefined) => string;

/**
 * 作者色按「首次出现的顺序」从色板头上依次取：people（people.xml）在先，再是 authors（见 reviewAuthorsOf）。
 * 色板按色相间隔排，前几位作者一定拿到差得最远的颜色；两边都没有的作者按名字哈希兜底。
 */
export function createAuthorColorOf(
  people: DocxPerson[] | null | undefined,
  authors: Iterable<string | null | undefined> = [],
): AuthorColorOf {
  const palette = DOCX_REVIEW_AUTHOR_COLORS;
  const indexByAuthor = new Map<string, number>();
  const add = (author: string | null | undefined) => {
    const name = author ?? "";
    if (!indexByAuthor.has(name)) indexByAuthor.set(name, indexByAuthor.size);
  };
  (people ?? []).forEach((person) => add(person.author));
  for (const author of authors) add(author);
  return (author) => {
    const name = author ?? "";
    const index = indexByAuthor.get(name) ?? stableHash(name);
    return palette[index % palette.length]!;
  };
}

/** 修订与批注的作者，按文档顺序（先修订后批注，含重复）：给 createAuthorColorOf 排取色顺序。 */
export function reviewAuthorsOf(
  model: Pick<DocxInspectResult, "comments" | "revisions">,
): (string | null | undefined)[] {
  return [
    ...(model.revisions ?? []).map((revision) => revision.author),
    ...(model.comments ?? []).map((comment) => comment.author),
  ];
}

export interface DocxCommentThread {
  id: string;
  root: DocxComment;
  replies: DocxComment[];
  resolved: boolean;
}

/** 按 parentId 把回复挂到顶层批注下（回复的回复也归到同一串），保持 comments 原顺序。 */
export function buildCommentThreads(
  comments: DocxComment[] | null | undefined,
): DocxCommentThread[] {
  const list = comments ?? [];
  const byId = new Map(list.map((comment) => [comment.id, comment]));
  const rootIdOf = (comment: DocxComment): string => {
    const seen = new Set<string>([comment.id]);
    let current = comment;
    while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
      current = byId.get(current.parentId)!;
      seen.add(current.id);
    }
    return current.id;
  };
  const threads = new Map<string, DocxCommentThread>();
  for (const comment of list) {
    const rootId = rootIdOf(comment);
    if (rootId === comment.id) {
      threads.set(rootId, { id: rootId, root: comment, replies: [], resolved: !!comment.done });
    }
  }
  for (const comment of list) {
    const rootId = rootIdOf(comment);
    if (rootId !== comment.id) threads.get(rootId)?.replies.push(comment);
  }
  return Array.from(threads.values());
}

const COMMENT_DATE_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "short", timeStyle: "short" };

/** 批注时间按界面语言显示；无日期或无法解析时不显示。 */
export function formatCommentDate(date: string | null | undefined, locale: string): string | null {
  if (!date) return null;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return parsed.toLocaleString(locale, COMMENT_DATE_FORMAT);
  } catch {
    return parsed.toLocaleString();
  }
}

export function hasReviewContent(
  model: Pick<DocxInspectResult, "comments" | "revisions">,
): boolean {
  return (model.comments?.length ?? 0) > 0 || (model.revisions?.length ?? 0) > 0;
}

function runHasRevision(run: DocxRun): boolean {
  return !!(run.revision || run.parentRevision || run.deletedText || run.formatChange);
}

/** 段落带修订（内容、格式、段落标记）：带标记视图下画页边竖线。 */
export function paragraphHasRevision(block: DocxParagraphModel): boolean {
  return !!(
    block.markRevision ||
    block.formatChange ||
    block.markFormatChange ||
    block.runs.some(runHasRevision)
  );
}

/**
 * 段落的 data-docx-changed：没有修订 → undefined；段落属性修订（对齐、缩进等，整段都变了）→ 空串，竖线标整段；
 * 其余（文字的插入 / 删除 / 格式修订、段落标记修订）→ 只标改动所在的行（WPS 的竖线按行标）。
 */
export function paragraphChangedAttr(block: DocxParagraphModel): string | undefined {
  if (!paragraphHasRevision(block)) return undefined;
  return block.formatChange ? "" : DOCX_CHANGED_LINES;
}

/** 行 / 单元格自身的修订（插入删除行、单元格修订、属性修订）：带标记视图画页边竖线。 */
export function rowHasRevision(row: DocxTableRow): boolean {
  return !!(
    row.revision ||
    row.formatChange ||
    row.cells.some((cell) => cell.revision || cell.formatChange)
  );
}

/** 修订模式关时的编辑保护：含修订或批注锚点的段落不进入编辑（修订模式开时不用它）。 */
export function paragraphHasReviewMarks(
  block: DocxParagraphModel,
  anchoredParagraphIds: ReadonlySet<string>,
): boolean {
  return (
    anchoredParagraphIds.has(block.id) ||
    paragraphHasRevision(block) ||
    block.runs.some((run) => (run.commentIds?.length ?? 0) > 0)
  );
}

export function anchoredParagraphIdsOf(comments: DocxComment[] | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const comment of comments ?? []) {
    const anchor = comment.anchor;
    if (!anchor) continue;
    ids.add(anchor.start.paragraphId);
    ids.add(anchor.end.paragraphId);
    if (anchor.reference) ids.add(anchor.reference.paragraphId);
  }
  return ids;
}

/** 批注 id（含回复）→ 所在串的顶层 id：回复常与顶层批注共用同一锚点区间。 */
export function threadIdByComment(threads: readonly DocxCommentThread[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const thread of threads) {
    result.set(thread.id, thread.id);
    for (const reply of thread.replies) result.set(reply.id, thread.id);
  }
  return result;
}
