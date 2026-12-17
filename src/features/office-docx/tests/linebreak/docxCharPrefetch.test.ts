import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DocxBlock, DocxRun } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { setDocxLineMeasurer, type LbMeasureRequest } from "../../linebreak/charMeasure";
import { prefetchDocxLineChars } from "../../linebreak/charPrefetch";
import { docxParagraphLines, setDocxLineEngineEnabled } from "../../linebreak/paragraphLines";

type Paragraph = Extract<DocxBlock, { kind: "paragraph" }>;

const SIZE_HALF_PT = 24;
const keyOf = (r: LbMeasureRequest) =>
  `${r.font.family}|${r.font.sizePx}|${r.font.bold ? 1 : 0}|${r.font.italic ? 1 : 0}|${r.ch}`;

function run(id: string, text: string, style: Partial<DocxRun["style"]> = {}): DocxRun {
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
      ...style,
    },
  } as DocxRun;
}

function paragraph(id: string, runs: DocxRun[]): Paragraph {
  return {
    kind: "paragraph",
    id,
    text: runs.map((r) => r.text).join(""),
    runs,
    style: { align: "left" },
  } as Paragraph;
}

function table(cells: DocxBlock[][]): DocxBlock {
  return {
    kind: "table",
    id: "t-1",
    rows: [
      {
        cells: cells.map((blocks, i) => ({
          text: "",
          paragraphs: blocks.filter((b): b is Paragraph => b.kind === "paragraph"),
          blocks,
          style: { widthTwips: 2000 + i },
        })),
      },
    ],
  } as unknown as DocxBlock;
}

const NESTED = paragraph("p-nested", [run("r-n", "嵌套 cell", { bold: true })]);
const BODY = paragraph("p-body", [
  run("r-1", "正文ab"),
  run("r-2", "粗体", { bold: true, sizeHalfPt: 32 }),
]);
// 没写字号：继承页面默认字号。
const CELL = paragraph("p-cell", [run("r-c", "单元格 x", { sizeHalfPt: undefined })]);
const BLOCKS: DocxBlock[] = [BODY, table([[CELL], [table([[NESTED]])]])];

describe("prefetchDocxLineChars 整篇一次量字", () => {
  let calls: LbMeasureRequest[][];

  beforeEach(() => {
    calls = [];
    setDocxLineMeasurer((requests) => {
      calls.push([...requests]);
      return requests.map(() => 8);
    });
  });

  afterEach(() => {
    setDocxLineMeasurer(null);
    setDocxLineEngineEnabled(null);
  });

  const input = {
    view: DOCX_REVIEW_VIEW.MARKUP,
    defaultFontFamily: "宋体",
    defaultSizeHalfPt: SIZE_HALF_PT,
  };

  it("正文、单元格、嵌套表格的字合成一批量一次；逐段断行要的字都在这一批里", () => {
    const blocks = [...BLOCKS];
    prefetchDocxLineChars(blocks, input);
    expect(calls).toHaveLength(1);
    const prefetched = new Set(calls[0]!.map(keyOf));
    calls = [];
    for (const block of [BODY, CELL, NESTED]) {
      docxParagraphLines({
        block,
        view: input.view,
        containerWidthPx: 400,
        grid: { pitchTwips: null, type: null, charSpace: null, defaultSizeHalfPt: SIZE_HALF_PT },
        defaultFontFamily: input.defaultFontFamily,
        editing: false,
        nested: false,
        settings: null,
      });
    }
    const perParagraph = calls.flat().map(keyOf);
    expect(perParagraph.length).toBeGreaterThan(0);
    expect(perParagraph.filter((key) => !prefetched.has(key))).toEqual([]);
  });

  it("同一份块重复渲染不再重走全篇", () => {
    const blocks = [...BLOCKS];
    prefetchDocxLineChars(blocks, input);
    prefetchDocxLineChars(blocks, input);
    expect(calls).toHaveLength(1);
    prefetchDocxLineChars(blocks, { ...input, view: DOCX_REVIEW_VIEW.FINAL });
    expect(calls).toHaveLength(2);
  });

  it("集中开关关闭时不量", () => {
    setDocxLineEngineEnabled(false);
    prefetchDocxLineChars([...BLOCKS], input);
    expect(calls).toHaveLength(0);
  });
});
