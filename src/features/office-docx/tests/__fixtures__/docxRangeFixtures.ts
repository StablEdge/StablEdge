/** 跨段编辑（docxRangeEdit / docxRangeSave）测试共用的 model、选项与小工具。 */
import type { DocxBlock, DocxRun, OfficeOp } from "../../../../generated/commands";
import type { DocxModel } from "../../model/docxModel";
import { buildDocxChangeSet } from "../../model/docxRangeSave";
import {
  applyRangeEdit,
  type DocxRangeEditFail,
  type DocxRangeEditOk,
  type DocxRangeEditOptions,
} from "../../model/docxRangeEdit";
import type { DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { paragraph, PLAIN_RUN_STYLE, run } from "./docxReviewFixtures";

export const ME = "Ann";
export const BOLD: DocxRun["style"] = { ...PLAIN_RUN_STYLE, bold: true };
export const CENTER = { align: "center" };
export const OPEN = { readOnly: false, isLocked: () => false };
export const DIRECT: DocxRangeEditOptions = { tracked: null, ...OPEN };
export const TRACKED: DocxRangeEditOptions = { tracked: { author: ME }, ...OPEN };

export function modelOf(blocks: DocxBlock[], sections?: DocxModel["sections"]): DocxModel {
  return {
    page: {
      widthTwips: 11906,
      heightTwips: 16838,
      margin: { topTwips: 1440, rightTwips: 1440, bottomTwips: 1440, leftTwips: 1440 },
    },
    blocks,
    images: [],
    twipsPerInch: 1440,
    ...(sections ? { sections } : {}),
  };
}

export const table = (
  id: string,
  extra: Partial<Extract<DocxBlock, { kind: "table" }>> = {},
): DocxBlock => ({
  kind: "table",
  id,
  rows: [
    {
      id: `${id}-r0`,
      cells: [
        {
          id: `${id}-r0c0`,
          text: "cell",
          paragraphs: [paragraph(`${id}-r0c0-p0`, [run("x", "cell")])],
        },
      ],
    },
  ],
  ...extra,
});
export const THREE = modelOf([
  paragraph("p0", [run("a", "Hello world")]),
  paragraph("p1", [run("b", "middle")]),
  paragraph("p2", [run("c", "tail end")], { style: CENTER }),
  paragraph("p3", [run("d", "after")]),
]);
export const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });
export const span = (s: [string, number], e: [string, number]) => ({
  start: at(...s),
  end: at(...e),
});
export const texts = (model: DocxModel) =>
  model.blocks.map((b) => (b.kind === "paragraph" ? b.text : b.id));
export const ids = (model: DocxModel) => model.blocks.map((b) => b.id);
export const paragraphs = (model: DocxModel) => model.blocks as DocxParagraphModel[];
export function ok(result: DocxRangeEditOk | DocxRangeEditFail): DocxRangeEditOk {
  if (!result.ok) throw new Error(`rejected: ${result.code}`);
  return result;
}
export const direct = (model: DocxModel, s: [string, number], e: [string, number], ps: string[]) =>
  applyRangeEdit(model, span(s, e), ps, DIRECT);
export const tracked = (model: DocxModel, s: [string, number], e: [string, number], ps: string[]) =>
  applyRangeEdit(model, span(s, e), ps, TRACKED);
export const opsOf = (original: DocxModel, current: DocxModel) =>
  buildDocxChangeSet(original, current).ops;
/** op 里用到的位置号：跨段替换给起止两个，改段落文字给一个。 */
export const wireIdsOf = (op: OfficeOp) =>
  op.kind === "docx_replace_range"
    ? [op.start.paragraph_id, op.end.paragraph_id]
    : op.kind === "docx_replace_paragraph_text"
      ? op.paragraph_id
      : null;
