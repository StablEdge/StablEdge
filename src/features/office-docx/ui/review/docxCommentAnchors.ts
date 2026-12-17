import type { DocxBlock } from "../../../../generated/commands";
import type { DocxCommentThread, DocxParagraphModel } from "./docxReviewModel";

/** 批注串在正文里的定位 run（气泡画在它所在的页、对着它所在的行）。 */

function forEachParagraph(blocks: DocxBlock[], visit: (paragraph: DocxParagraphModel) => void) {
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      visit(block);
      continue;
    }
    for (const row of block.rows) {
      for (const cell of row.cells) forEachParagraph(cell.paragraphs ?? [], visit);
    }
  }
}

/** 批注的定位 run。run id 只在段内唯一（r0、r1 …），要连段落 id 一起认，否则会认到别的段落的同号 run 上。 */
export interface DocxAnchorRun {
  paragraphId: string;
  runId: string;
}

/** 每串批注的定位 run：顶层批注的首个锚点 run，没有则取回复的。 */
export function threadAnchorRuns(
  threads: readonly DocxCommentThread[],
  blocks: DocxBlock[],
): Map<string, DocxAnchorRun> {
  const firstRuns = firstAnchorRuns(blocks);
  const result = new Map<string, DocxAnchorRun>();
  for (const thread of threads) {
    const ids = [thread.id, ...thread.replies.map((reply) => reply.id)];
    const anchorRun = ids.map((id) => firstRuns.get(id)).find((found) => found !== undefined);
    if (anchorRun) result.set(thread.id, anchorRun);
  }
  return result;
}

/** 每条批注在文档顺序里第一个覆盖它的 run：气泡只在这个 run 所在页出现，跨页区间不重复。 */
export function firstAnchorRuns(blocks: DocxBlock[]): Map<string, DocxAnchorRun> {
  const result = new Map<string, DocxAnchorRun>();
  forEachParagraph(blocks, (paragraph) => {
    for (const run of paragraph.runs) {
      for (const commentId of run.commentIds ?? []) {
        if (!result.has(commentId)) {
          result.set(commentId, { paragraphId: paragraph.id, runId: run.id });
        }
      }
    }
  });
  return result;
}
