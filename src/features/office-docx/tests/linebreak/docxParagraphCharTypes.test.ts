import { describe, expect, expectTypeOf, it } from "vitest";

import { DOCX_REVIEW_VIEW } from "../../constants";
import type {
  LbCharSource as ExportedCharSource,
  LbParagraphFont as ExportedParagraphFont,
  LbRunPart as ExportedRunPart,
} from "../../linebreak/paragraphChars";
import type { LbCharSource, LbParagraphFont, LbRunPart } from "../../linebreak/paragraphCharTypes";
import { applyRubyUnits, rubyMeasureRequests } from "../../linebreak/rubyChars";
import { charsOf } from "./__fixtures__/docxLineBreakerFixtures";

const PARAGRAPH: LbParagraphFont = { fontFamily: "SimSun", sizeHalfPt: 21, gridExtraPt: 0 };

/** 出处与段落字体类型下沉到 linebreak/paragraphCharTypes，断开 paragraphChars ↔ rubyChars 的循环。 */
describe("段落逐字类型下沉为叶子模块", () => {
  it("paragraphChars 仍按原名导出同一组类型，rubyChars 收的也是它们", () => {
    expectTypeOf<ExportedCharSource>().toEqualTypeOf<LbCharSource>();
    expectTypeOf<ExportedParagraphFont>().toEqualTypeOf<LbParagraphFont>();
    expectTypeOf<ExportedRunPart>().toEqualTypeOf<LbRunPart>();
    expectTypeOf<Parameters<typeof applyRubyUnits>[1]>().toEqualTypeOf<readonly LbCharSource[]>();
    expectTypeOf<Parameters<typeof rubyMeasureRequests>[2]>().toEqualTypeOf<LbParagraphFont>();
  });

  it("没有注音 run 时不出量字请求，也不改字", () => {
    const chars = charsOf("あい");
    const before = chars.map((c) => ({ ...c }));
    const sources: LbCharSource[] = [
      { runId: "r1", part: "text", index: 0 },
      { runId: "r1", part: "text", index: 1 },
    ];
    expect(rubyMeasureRequests([], DOCX_REVIEW_VIEW.FINAL, PARAGRAPH)).toEqual([]);
    applyRubyUnits(chars, sources, [], DOCX_REVIEW_VIEW.FINAL, PARAGRAPH);
    expect(chars).toEqual(before);
  });
});
