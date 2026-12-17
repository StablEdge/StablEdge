import type { DocxRun, DocxRunRevision, DocxRunRevisionKind } from "../../../generated/commands";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import type { DocxModel } from "./docxModel";

/**
 * 修订模式下的段落编辑：保存前在本地模拟 worker 写出的 w:ins / w:del，让编辑后立即看到修订标记。
 *
 * 口径与 office-worker/docx-tracked-edit.mjs 一致：以磁盘版段落（original）为基准取公共前后缀，
 * 中间被删的部分写成删除修订（作者自己插入的文字直接删掉）；新文字写成插入修订，放在被删部分之后。
 * 每次都从 original 重算，所以反复编辑、改回原样都不会累积出多余的修订。
 * 本地修订的 id 带 LOCAL_REVISION_PREFIX 前缀、没有日期；保存后按磁盘重新解析换成真实修订。
 */

export const LOCAL_REVISION_PREFIX = "local-";
const DELETE_PIECE_SUFFIX = "~del";
const AFTER_PIECE_SUFFIX = "~after";
const INSERT_PIECE_SUFFIX = "~ins";
const INSERT_KINDS: ReadonlySet<DocxRunRevisionKind> = new Set(["ins", "moveTo"]);
const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;
const LOW_SURROGATE_MIN = 0xdc00;
const LOW_SURROGATE_MAX = 0xdfff;
/** 空段落没有可借用样式的 run 时：不设颜色、字号（继承段落 / 文档缺省）。 */
export const PLAIN_STYLE: DocxRun["style"] = {
  bold: false,
  italic: false,
  underline: false,
  color: "",
  sizeHalfPt: null,
};

function isHighSurrogate(code: number): boolean {
  return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX;
}

function isLowSurrogate(code: number): boolean {
  return code >= LOW_SURROGATE_MIN && code <= LOW_SURROGATE_MAX;
}

export interface TextDiff {
  /** 被删区间 [start, end)：磁盘版最终文字里的 UTF-16 偏移。 */
  start: number;
  end: number;
  inserted: string;
}

/** 公共前后缀差异；不会把代理对拆开。 */
export function diffParagraphText(before: string, after: string): TextDiff {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix += 1;
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) prefix -= 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix -= 1;
  return {
    start: prefix,
    end: before.length - suffix,
    inserted: after.slice(prefix, after.length - suffix),
  };
}

function insertionLayer(run: DocxRun): DocxRunRevision | null {
  if (run.revision && INSERT_KINDS.has(run.revision.kind)) return run.revision;
  if (run.parentRevision && INSERT_KINDS.has(run.parentRevision.kind)) return run.parentRevision;
  return null;
}

export function localRevision(kind: DocxRunRevisionKind, paragraphId: string, author: string) {
  return { kind, id: `${LOCAL_REVISION_PREFIX}${kind}-${paragraphId}`, author, date: null };
}

/** 一个 run 被删掉的那部分：自己插入的直接消失；别人插入的变成「插入里套删除」。 */
export function deletedPiece(run: DocxRun, text: string, paragraphId: string, author: string) {
  const inserted = insertionLayer(run);
  if (inserted && inserted.author === author) return null;
  return {
    ...run,
    text: "",
    deletedText: text,
    revision: localRevision("del", paragraphId, author),
    parentRevision: inserted,
  };
}

/** 以磁盘版段落为基准，按新文字生成带本地修订的 runs。 */
export function trackedParagraphRuns(
  base: DocxParagraphModel,
  text: string,
  author: string,
): DocxRun[] {
  const diff = diffParagraphText(base.text, text);
  const pieces: DocxRun[] = [];
  let inserted = diff.inserted.length === 0;
  const pushInsertion = (styleSource: DocxRun | undefined) => {
    if (inserted) return;
    inserted = true;
    pieces.push({
      id: `${base.id}${INSERT_PIECE_SUFFIX}`,
      text: diff.inserted,
      style: styleSource?.style ?? base.runs[0]?.style ?? PLAIN_STYLE,
      revision: localRevision("ins", base.id, author),
    });
  };
  let offset = 0;
  for (const run of base.runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;
    if (run.text.length === 0) {
      pieces.push(run);
      continue;
    }
    const cutStart = Math.min(Math.max(diff.start - runStart, 0), run.text.length);
    const cutEnd = Math.min(Math.max(diff.end - runStart, 0), run.text.length);
    const head = run.text.slice(0, cutStart);
    const middle = run.text.slice(cutStart, cutEnd);
    const tail = run.text.slice(cutEnd);
    if (head) pieces.push({ ...run, text: head });
    if (middle) {
      const piece = deletedPiece(run, middle, base.id, author);
      if (piece) pieces.push({ ...piece, id: head ? `${run.id}${DELETE_PIECE_SUFFIX}` : run.id });
    }
    if (diff.end >= runStart && diff.end <= runEnd) pushInsertion(run);
    if (tail) {
      const keepId = !head && !middle;
      pieces.push({ ...run, text: tail, id: keepId ? run.id : `${run.id}${AFTER_PIECE_SUFFIX}` });
    }
  }
  pushInsertion(base.runs[base.runs.length - 1]);
  return pieces;
}

function findParagraph(model: DocxModel, paragraphId: string): DocxParagraphModel | undefined {
  return model.blocks.find(
    (block): block is DocxParagraphModel => block.kind === "paragraph" && block.id === paragraphId,
  );
}

/**
 * 修订模式下提交一段的编辑：runs 换成本地修订、text 换成新文字，并登记这段保存时按修订写。
 * 改回原样时恢复磁盘版 runs 并撤掉登记（不产生 op）。
 */
export function applyTrackedParagraphEdit(
  model: DocxModel,
  original: DocxModel,
  paragraphId: string,
  text: string,
  author: string,
): DocxModel {
  const base = findParagraph(original, paragraphId);
  if (!base) return model;
  const trackedEdits = { ...model.trackedEdits };
  const unchanged = base.text === text;
  if (unchanged) delete trackedEdits[paragraphId];
  else trackedEdits[paragraphId] = { author };
  const runs = unchanged ? base.runs : trackedParagraphRuns(base, text, author);
  return {
    ...model,
    trackedEdits,
    blocks: model.blocks.map((block) =>
      block.kind === "paragraph" && block.id === paragraphId ? { ...block, text, runs } : block,
    ),
  };
}

/** ChangeSet 里有修订式改段落：保存后要按磁盘重新解析，把本地模拟的修订换成真实的。 */
export function hasTrackedOps(ops: readonly { kind: string; tracked?: unknown }[]): boolean {
  return ops.some((op) => op.kind === "docx_replace_paragraph_text" && Boolean(op.tracked));
}
