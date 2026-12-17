import type { DocxBlock, DocxRun } from "../../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../../constants";
import type { LbMeasureRequest } from "../../../linebreak/charMeasure";
import {
  docxParagraphLines,
  type DocxParagraphLineInput,
  type DocxParagraphLines,
  type LbRunLayout,
} from "../../../linebreak/paragraphLines";

/** docxParagraphLines 各测试共用的造数：假量字器、run / 段落、落版结果的读法。 */

export type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;
export type RunStyle = Partial<DocxRun["style"]> & {
  characterScale?: number;
  characterSpacingTwips?: number;
  langEastAsia?: string;
  kernHalfPt?: number;
};

// 12pt = 16px；假量字器：全角 1em、ASCII 0.5em，加粗多 1px（浏览器合成粗体的样子）。
export const SIZE_HALF_PT = 24;
export const EM = 16;
const ASCII_RE = /^[\x20-\x7e]$/;
const fakeWidth = (r: LbMeasureRequest) =>
  (ASCII_RE.test(r.ch) ? 0.5 : 1) * r.font.sizePx + (r.font.bold ? 1 : 0);
export const fakeMeasurer = (requests: readonly LbMeasureRequest[]) => requests.map(fakeWidth);

export function run(id: string, text: string, style: RunStyle = {}, extra: object = {}): DocxRun {
  return {
    id,
    text,
    style: {
      bold: false,
      italic: false,
      underline: false,
      fontFamily: "宋体",
      latinFontFamily: "Times New Roman",
      color: null,
      sizeHalfPt: SIZE_HALF_PT,
      ...style,
    },
    ...extra,
  } as DocxRun;
}

export function paragraph(runs: DocxRun[], extra: object = {}): Paragraph {
  return {
    kind: "paragraph",
    id: "p-1",
    text: runs.map((r) => r.text).join(""),
    runs,
    style: {
      align: "left",
      marginTopTwips: null,
      marginBottomTwips: null,
      lineTwips: null,
      lineRule: null,
      leftIndentTwips: null,
      rightIndentTwips: null,
      firstLineIndentTwips: null,
    },
    ...extra,
  } as Paragraph;
}

export function lines(block: Paragraph, overrides: Partial<DocxParagraphLineInput> = {}) {
  return docxParagraphLines({
    block,
    view: DOCX_REVIEW_VIEW.MARKUP,
    containerWidthPx: 4 * EM,
    grid: null,
    defaultFontFamily: "宋体",
    editing: false,
    nested: false,
    settings: null,
    ...overrides,
  });
}

export function layoutOf(result: DocxParagraphLines | null, runId: string): LbRunLayout {
  if (result?.kind !== "on") throw new Error(`expected engine on, got ${JSON.stringify(result)}`);
  return result.runs.get(runId)!;
}

/** 在哪些码位前换行。 */
export const breaks = (chars: { br: boolean }[]) => chars.flatMap((c, i) => (c.br ? [i] : []));
