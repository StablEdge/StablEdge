import type { DocxRun } from "../../../generated/commands";
import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import { RANGE_RUN_SUFFIX } from "./docxRangeConstants";
import { newTextRuns, paragraphFrom, sliceRuns, templateStyle } from "./docxRangeRuns";
import { deletedPiece, localRevision } from "./docxTrackedEdit";

/**
 * 修订模式下的跨段替换在本地模型上的模拟（口径同 office-worker/docx-range-tracked.mjs）：
 * 删掉的字写成删除修订（作者自己插入的直接消失），首段与中间段的段落标记标删除；
 * 新文字是插入修订，放在末段被删部分之后；多段粘贴时新增的段落标记是插入，末段保留自己的标记。
 * 所有已有段落都留着、key 不变；新段落插在末段之前，用 newKeys（与 worker 一样：末段元素保留，前面新建）。
 * 本地修订 id 带 LOCAL_REVISION_PREFIX，保存后按磁盘重新解析换成真实修订。
 */

export interface TrackedRangeInput {
  first: DocxParagraphModel;
  middle: readonly DocxParagraphModel[];
  last: DocxParagraphModel;
  /** 首段起点、末段终点（段内最终版 text 偏移）。 */
  start: number;
  end: number;
  texts: readonly string[];
  author: string;
  /** 新拆出的段落的 key（texts.length - 1 个）。 */
  newKeys: readonly DocxBlockKey[];
}

function deleteRuns(runs: readonly DocxRun[], paragraphId: string, author: string): DocxRun[] {
  const out: DocxRun[] = [];
  for (const run of runs) {
    if (run.text.length === 0) {
      out.push(run);
      continue;
    }
    const piece = deletedPiece(run, run.text, paragraphId, author);
    if (piece) out.push({ ...piece, id: `${run.id}${RANGE_RUN_SUFFIX}-del` });
  }
  return out;
}

function insertedRuns(
  paragraphId: string,
  index: number,
  text: string,
  style: DocxRun["style"],
  author: string,
) {
  return newTextRuns(paragraphId, index, text, style, localRevision("ins", paragraphId, author));
}

/** 末段之前插入的新段落（首段起依次）：段落格式照末段，段落标记是插入。 */
function newParagraphs(
  input: TrackedRangeInput,
  firstRuns: DocxRun[],
  style: DocxRun["style"],
): DocxParagraphModel[] {
  const { last, texts, author, newKeys } = input;
  const out: DocxParagraphModel[] = [];
  for (let i = 0; i < texts.length - 1; i += 1) {
    const id = newKeys[i];
    const lead = i === 0 ? firstRuns : [];
    const runs = [...lead, ...insertedRuns(id, i, texts[i], style, author)];
    const block = paragraphFrom(last, id, runs, null);
    out.push({
      ...block,
      numberingText: last.numberingText,
      markRevision: localRevision("ins", id, author),
    });
  }
  return out;
}

function lastParagraph(
  input: TrackedRangeInput,
  id: string,
  lead: DocxRun[],
  style: DocxRun["style"],
): DocxParagraphModel {
  const { last, texts, author, end } = input;
  const k = texts.length;
  const tail = sliceRuns(last.runs, end, last.text.length);
  const runs = [...lead, ...insertedRuns(id, k - 1, texts[k - 1], style, author), ...tail];
  return paragraphFrom(last, id, runs, last.anchors);
}

/** 同一段内：首尾就是这一段。 */
function trackedWithinParagraph(input: TrackedRangeInput): DocxParagraphModel[] {
  const { last, start, end, texts, author } = input;
  const head = sliceRuns(last.runs, 0, start);
  const removed = sliceRuns(last.runs, start, end);
  const style = templateStyle(removed, head, sliceRuns(last.runs, end, last.text.length));
  const lead = [...head, ...deleteRuns(removed, last.id, author)];
  if (texts.length === 1) return [lastParagraph(input, last.id, lead, style)];
  return [...newParagraphs(input, lead, style), lastParagraph(input, last.id, [], style)];
}

/** 修订模式的替换结果：替换掉 first…last（含中间段）的块，按文档顺序。 */
export function trackedRangeBlocks(input: TrackedRangeInput): DocxParagraphModel[] {
  const { first, middle, last, start, end, texts, author } = input;
  if (first.id === last.id) return trackedWithinParagraph(input);
  const firstKept = sliceRuns(first.runs, 0, start);
  const firstRemoved = sliceRuns(first.runs, start, first.text.length);
  const lastRemoved = sliceRuns(last.runs, 0, end);
  const removed = [...firstRemoved, ...middle.flatMap((block) => block.runs), ...lastRemoved];
  const style = templateStyle(removed, firstKept, sliceRuns(last.runs, end, last.text.length));
  const markDeleted = (block: DocxParagraphModel, runs: DocxRun[]): DocxParagraphModel => ({
    ...paragraphFrom(block, block.id, runs, block.anchors),
    markRevision: localRevision("del", block.id, author),
  });
  const head = [
    markDeleted(first, [...firstKept, ...deleteRuns(firstRemoved, first.id, author)]),
    ...middle.map((block) => markDeleted(block, deleteRuns(block.runs, block.id, author))),
  ];
  const lead = deleteRuns(lastRemoved, last.id, author);
  if (texts.length === 1) return [...head, lastParagraph(input, last.id, lead, style)];
  return [...head, ...newParagraphs(input, lead, style), lastParagraph(input, last.id, [], style)];
}
