import { describe, expect, it } from "vitest";
import type {
  PptxModel,
  PptxParagraph,
} from "../../../components/editor/office/pptx/model/pptxModel";
import { replaceAllPptxMatches, replaceParagraphSpans, replacePptxMatch } from "./pptxReplace";

const loose = { matchCase: false, wholeWord: false };

function paragraph(id: string, ...texts: string[]): PptxParagraph {
  return {
    id,
    runs: texts.map((text, i) => ({
      id: `${id}-r${i}`,
      text,
      style: { bold: i % 2 === 1 },
      ...(text === "\n" ? { isBreak: true } : {}),
    })),
  } as unknown as PptxParagraph;
}

function texts(p: PptxParagraph) {
  return p.runs.map((run) => [run.id, run.text]);
}

function deck(): PptxModel {
  return {
    slides: [
      {
        index: 0,
        shapes: [{ paragraphs: [paragraph("a", "增长率", "增长"), paragraph("b", "无关")] }],
        tables: [
          {
            rows: [
              [
                { merged: false, paragraphs: [paragraph("c", "收入增长")] },
                { merged: true, paragraphs: [paragraph("d", "增长")] },
              ],
            ],
          },
        ],
      },
      { index: 1, shapes: [{ paragraphs: [paragraph("e", "无关")] }], tables: [] },
    ],
  } as unknown as PptxModel;
}

describe("replaceParagraphSpans", () => {
  it("跨 run 的命中：替换文字放进第一个 run，后面的 run 删字，删空就去掉", () => {
    const p = paragraph("p", "Hel", "lo", " wor", "ld");
    // 「lo wo」跨 r1、r2。
    const next = replaceParagraphSpans(p, [{ offset: 3, length: 5 }], "XY");
    expect(texts(next)).toEqual([
      ["p-r0", "Hel"],
      ["p-r1", "XY"],
      ["p-r2", "r"],
      ["p-r3", "ld"],
    ]);
    expect(next.runs[1].style).toBe(p.runs[1].style);
    // 整个 run 被覆盖、删空就去掉。
    expect(texts(replaceParagraphSpans(p, [{ offset: 2, length: 7 }], "-"))).toEqual([
      ["p-r0", "He-"],
      ["p-r3", "ld"],
    ]);
  });

  it("同一段多个命中从后往前换；全删空时留一个空 run；碰到换行 run 不换", () => {
    const p = paragraph("p", "abab");
    expect(
      texts(
        replaceParagraphSpans(
          p,
          [
            { offset: 0, length: 2 },
            { offset: 2, length: 2 },
          ],
          "c",
        ),
      ),
    ).toEqual([["p-r0", "cc"]]);
    expect(
      texts(replaceParagraphSpans(paragraph("q", "x", "y"), [{ offset: 0, length: 2 }], "")),
    ).toEqual([["q-r0", ""]]);
    const withBreak = paragraph("r", "a", "\n", "b");
    expect(replaceParagraphSpans(withBreak, [{ offset: 0, length: 3 }], "z")).toBe(withBreak);
  });
});

describe("replacePptxMatch / replaceAllPptxMatches", () => {
  it("按段落 key 和段内序号只换那一个", () => {
    const model = deck();
    const next = replacePptxMatch(
      model,
      { slideIndex: 0, paragraphKey: "a-r0", ordinalInParagraph: 1 },
      { query: "增长", options: loose, replacement: "下降" },
    );
    expect(texts(next.slides[0].shapes[0].paragraphs[0])).toEqual([
      ["a-r0", "增长率"],
      ["a-r1", "下降"],
    ]);
    expect(next.slides[0].shapes[0].paragraphs[1]).toBe(model.slides[0].shapes[0].paragraphs[1]);
    expect(next.slides[1]).toBe(model.slides[1]);
  });

  it("全部替换跳过合并续格，返回处数；没有命中时原样返回", () => {
    const model = deck();
    const { model: next, count } = replaceAllPptxMatches(model, {
      query: "增长",
      options: loose,
      replacement: "降",
    });
    expect(count).toBe(3);
    expect(texts(next.slides[0].tables[0].rows[0][0].paragraphs[0])).toEqual([["c-r0", "收入降"]]);
    expect(next.slides[0].tables[0].rows[0][1]).toBe(model.slides[0].tables[0].rows[0][1]);
    const none = replaceAllPptxMatches(model, { query: "没有", options: loose, replacement: "x" });
    expect(none).toEqual({ model, count: 0 });
  });
});
