// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseParagraph } from "../model/pptxModel";
import type { PptxTheme } from "../model/pptxTheme";

const THEME: PptxTheme = {
  colors: { dk1: "#000000", lt1: "#ffffff" },
  majorLatin: null,
  minorLatin: null,
};

function para(inner: string): Element {
  const doc = new DOMParser().parseFromString(
    `<root xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${inner}</root>`,
    "application/xml",
  );
  const p = doc.documentElement.firstElementChild;
  if (!p) throw new Error("no paragraph");
  return p;
}

describe("parseParagraph line breaks and run inheritance", () => {
  it("turns a:br into newline break runs preserving order (P0)", () => {
    const p = para(
      '<a:p><a:r><a:rPr sz="1600"/><a:t>line1</a:t></a:r><a:br/><a:br/><a:r><a:t>line2</a:t></a:r></a:p>',
    );
    const result = parseParagraph(p, "sp-p0", THEME, null, () => null);
    expect(result.runs.map((r) => r.text)).toEqual(["line1", "\n", "\n", "line2"]);
    expect(result.runs.filter((r) => r.isBreak === true).length).toBe(2);
  });

  it("does not inherit a sibling run's explicit rPr (PowerPoint has no sibling inheritance)", () => {
    // run1 显式 1600，run2 无 rPr：PowerPoint 走默认而非继承 run1，故 fontSizeHpt 为 null。
    const p = para(
      '<a:p><a:r><a:rPr sz="1600"/><a:t>a</a:t></a:r><a:br/><a:r><a:t>b</a:t></a:r></a:p>',
    );
    const result = parseParagraph(p, "sp-p0", THEME, null, () => null);
    const second = result.runs.find((r) => r.text === "b");
    expect(second?.style.fontSizeHpt).toBeNull();
  });

  it("keeps style differences: no-rPr run after a styled run uses defaults, not the sibling", () => {
    // 复刻 modern slide5 卡片：run1=1400 灰，run2 无 rPr 应回默认（不染成 run1 的灰/小字）。
    const p = para(
      '<a:p><a:r><a:rPr sz="1400" b="0"><a:solidFill><a:srgbClr val="636e72"/></a:solidFill></a:rPr>' +
        "<a:t>desc</a:t></a:r>" +
        "<a:br/><a:r><a:t>value</a:t></a:r></a:p>",
    );
    const result = parseParagraph(p, "sp-p0", THEME, null, () => null);
    const first = result.runs.find((r) => r.text === "desc");
    const second = result.runs.find((r) => r.text === "value");
    expect(first?.style.fontSizeHpt).toBe(1400);
    expect(first?.style.colorHex).toBe("#636e72");
    expect(second?.style.fontSizeHpt).toBeNull();
    expect(second?.style.colorHex).toBeNull();
  });

  it("keeps each run's own explicit rPr (no sibling flattening)", () => {
    const p = para(
      '<a:p><a:r><a:rPr sz="2400" b="1"/><a:t>big</a:t></a:r>' +
        '<a:r><a:rPr sz="1000"/><a:t>small</a:t></a:r></a:p>',
    );
    const result = parseParagraph(p, "sp-p0", THEME, null, () => null);
    expect(result.runs.find((r) => r.text === "big")?.style.fontSizeHpt).toBe(2400);
    expect(result.runs.find((r) => r.text === "big")?.style.bold).toBe(true);
    expect(result.runs.find((r) => r.text === "small")?.style.fontSizeHpt).toBe(1000);
  });

  it("falls back to a single empty run for an empty paragraph", () => {
    const result = parseParagraph(para("<a:p/>"), "sp-p0", THEME, null, () => null);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0].text).toBe("");
  });
});
