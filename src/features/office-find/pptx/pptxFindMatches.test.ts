import { describe, expect, it } from "vitest";
import type { PptxModel } from "../../../components/editor/office/pptx/model/pptxModel";
import { collectPptxFindMatches, firstMatchFrom, PPTX_FIND_AREA } from "./pptxFindMatches";

const loose = { matchCase: false, wholeWord: false };

function paragraph(id: string, ...texts: string[]) {
  return { id, runs: texts.map((text, i) => ({ id: `${id}-r${i}`, text })) };
}

function slide(index: number, options: { shapes?: unknown[]; tables?: unknown[] }) {
  return {
    index,
    partName: `ppt/slides/slide${index + 1}.xml`,
    shapes: options.shapes ?? [],
    tables: options.tables ?? [],
  };
}

function deck(...slides: unknown[]): PptxModel {
  return { slides } as unknown as PptxModel;
}

describe("collectPptxFindMatches", () => {
  const model = deck(
    slide(0, {
      // 文档顺序：表格（order 1）在标题（order 2）之前。
      shapes: [{ order: 2, paragraphs: [paragraph("s0p0", "增长", "率增长")] }],
      tables: [
        {
          order: 1,
          rows: [
            [
              { merged: false, paragraphs: [paragraph("t0c0", "收入增长")] },
              { merged: true, paragraphs: [paragraph("t0c1", "增长")] },
            ],
          ],
        },
      ],
    }),
    slide(1, { shapes: [{ order: 1, paragraphs: [paragraph("s1p0", "无关")] }] }),
    slide(2, { shapes: [{ order: 1, paragraphs: [paragraph("s2p0", "增长")] }] }),
  );
  const notes = new Map([["ppt/slides/slide2.xml", ["备注里也有增长", "再增长一次"]]]);

  it("按页、页内文档顺序、最后备注排列；合并续格不算；命中可跨 run", () => {
    const result = collectPptxFindMatches(model, notes, "增长", loose);
    expect(
      result.matches.map((m) => [m.slideIndex, m.area, m.paragraphKey, m.ordinalInParagraph]),
    ).toEqual([
      [0, PPTX_FIND_AREA.SLIDE, "t0c0-r0", 0],
      [0, PPTX_FIND_AREA.SLIDE, "s0p0-r0", 0],
      [0, PPTX_FIND_AREA.SLIDE, "s0p0-r0", 1],
      [1, PPTX_FIND_AREA.NOTES, "0", 0],
      [1, PPTX_FIND_AREA.NOTES, "1", 0],
      [2, PPTX_FIND_AREA.SLIDE, "s2p0-r0", 0],
    ]);
    expect(result.perSlide).toEqual([3, 2, 1]);
    expect(result.perSlideNotes).toEqual([0, 2, 0]);
    expect(result.truncated).toBe(false);
  });

  it("跨 run 的命中按段落整串算", () => {
    const result = collectPptxFindMatches(model, new Map(), "长率", loose);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].offset).toBe(1);
  });

  it("空查找词没有命中；到上限就停并标 truncated", () => {
    expect(collectPptxFindMatches(model, notes, "  ", loose).matches).toEqual([]);
    const capped = collectPptxFindMatches(model, notes, "增长", loose, 2);
    expect(capped.matches).toHaveLength(2);
    expect(capped.truncated).toBe(true);
  });

  it("firstMatchFrom 从当前页往后找，后面没有就回到第一个", () => {
    const { matches } = collectPptxFindMatches(model, notes, "增长", loose);
    expect(firstMatchFrom(matches, 1)).toBe(3);
    expect(firstMatchFrom(matches, 3)).toBe(0);
    expect(firstMatchFrom([], 0)).toBe(-1);
  });
});
