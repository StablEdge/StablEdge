import { describe, expect, it } from "vitest";
import { hasFootnoteReference, mergeContinuousSections } from "./docx-sections.mjs";

const sectPr = ({ type = "", top = 1440, grid = `<w:docGrid w:linePitch="326"/>`, cols = "" } = {}) =>
  `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="11906" w:h="16838"/>` +
  `<w:pgMar w:top="${top}" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="998" w:gutter="0"/>` +
  `${cols}${grid}</w:sectPr>`;
const sections = (...counts) => counts.map((blockCount) => ({ page: {}, blockCount }));
const counts = (list) => list.map((section) => section.blockCount);

describe("mergeContinuousSections", () => {
  it("版心相同的连续分节并进上一节，另起页的分节不动", () => {
    const input = sections(3, 2, 4, 1);
    const sectPrs = [sectPr(), sectPr({ type: "continuous" }), sectPr({ type: "continuous" }), sectPr()];
    const merged = mergeContinuousSections(input, sectPrs);
    expect(counts(merged)).toEqual([9, 1]);
    // 入参不改写。
    expect(counts(input)).toEqual([3, 2, 4, 1]);
  });

  it("没有可并的节时原样返回", () => {
    const input = sections(3, 2);
    expect(mergeContinuousSections(input, [sectPr(), sectPr({ type: "nextPage" })])).toBe(input);
  });

  it("版心不同（页边距 / 行网格）的连续分节仍另起一页", () => {
    const input = sections(1, 1, 1);
    const sectPrs = [
      sectPr(),
      sectPr({ type: "continuous", top: 2000 }),
      sectPr({ type: "continuous", top: 2000, grid: `<w:docGrid w:type="lines" w:linePitch="312"/>` }),
    ];
    expect(counts(mergeContinuousSections(input, sectPrs))).toEqual([1, 1, 1]);
  });

  it("没启用网格时 linePitch 不同不算版心不同；分栏数不同也照并", () => {
    const input = sections(1, 1, 1);
    const sectPrs = [
      sectPr(),
      sectPr({ type: "continuous", grid: `<w:docGrid w:linePitch="312"/>` }),
      sectPr({ type: "continuous", cols: `<w:cols w:num="2" w:space="720"/>` }),
    ];
    expect(counts(mergeContinuousSections(input, sectPrs))).toEqual([3]);
  });

  it("上一节有脚注时连续分节另起一页", () => {
    const input = sections(1, 1, 1);
    const sectPrs = [sectPr(), sectPr({ type: "continuous" }), sectPr({ type: "continuous" })];
    expect(counts(mergeContinuousSections(input, sectPrs, [true, false, false]))).toEqual([1, 2]);
  });
});

describe("hasFootnoteReference", () => {
  it("只认脚注引用", () => {
    expect(hasFootnoteReference(`<w:r><w:footnoteReference w:id="2"/></w:r>`)).toBe(true);
    expect(hasFootnoteReference(`<w:r><w:endnoteReference w:id="2"/></w:r>`)).toBe(false);
  });
});
