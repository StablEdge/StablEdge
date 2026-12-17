import { describe, expect, it } from "vitest";
import {
  formatRangeRef,
  formulaRefColorVar,
  quoteSheetName,
  tokenizeFormulaRefs,
} from "./formulaRefTokens";

const texts = (formula: string) => tokenizeFormulaRefs(formula).map((t) => t.text);

describe("tokenizeFormulaRefs", () => {
  it("finds cells and areas with positions and 0-based ranges", () => {
    const tokens = tokenizeFormulaRefs("=SUM(E3:E8)*F12+G5");
    expect(tokens.map((t) => [t.text, t.start, t.end, t.kind])).toEqual([
      ["E3:E8", 5, 10, "area"],
      ["F12", 12, 15, "cell"],
      ["G5", 16, 18, "cell"],
    ]);
    expect(tokens[0]?.range).toEqual({ r0: 2, c0: 4, r1: 7, c1: 4 });
    expect(tokens.map((t) => t.colorIndex)).toEqual([0, 1, 2]);
  });

  it("normalizes reversed areas and ignores $ when assigning colours", () => {
    const tokens = tokenizeFormulaRefs("=B3:A1+$A$1:$B$3+A1");
    expect(tokens[0]?.range).toEqual({ r0: 0, c0: 0, r1: 2, c1: 1 });
    expect(tokens.map((t) => t.colorIndex)).toEqual([0, 0, 1]);
  });

  it("reads whole columns and whole rows", () => {
    const tokens = tokenizeFormulaRefs("=SUM(A:C)+SUM($2:$5)");
    expect(tokens.map((t) => [t.text, t.kind])).toEqual([
      ["A:C", "cols"],
      ["$2:$5", "rows"],
    ]);
    expect(tokens[0]?.range).toEqual({ r0: 0, c0: 0, r1: 1_048_575, c1: 2 });
    expect(tokens[1]?.range).toEqual({ r0: 1, c0: 0, r1: 4, c1: 16_383 });
  });

  it("keeps sheet prefixes, including quoted names and sheet names that look like cells", () => {
    const tokens = tokenizeFormulaRefs("=Q1!A1+'My ''Q'' Sheet'!B2:C3+订单!D4");
    expect(tokens.map((t) => [t.text, t.sheetName])).toEqual([
      ["Q1!A1", "Q1"],
      ["'My ''Q'' Sheet'!B2:C3", "My 'Q' Sheet"],
      ["订单!D4", "订单"],
    ]);
  });

  it("gives the same reference on different sheets different colours", () => {
    const tokens = tokenizeFormulaRefs("=A1+Sheet2!A1+sheet2!$A$1");
    expect(tokens.map((t) => t.colorIndex)).toEqual([0, 1, 1]);
  });

  it("skips strings, function names, defined names and numbers", () => {
    expect(texts('=IF(A1="B2",LOG10(C3),Sales2024+1.5)')).toEqual(["A1", "C3"]);
    expect(texts("=ATAN2(1,2)+XFE1+A0")).toEqual([]);
  });

  it("skips structured and external workbook references", () => {
    expect(texts("=SUM(Table1[[#This Row],[Qty]])*B2")).toEqual(["B2"]);
    expect(texts("=[Book2.xlsx]Sheet1!A1+'[Book2.xlsx]My Sheet'!B1+C1")).toEqual(["C1"]);
  });

  it("works without the leading equals sign and cycles through 8 colours", () => {
    const formula = Array.from({ length: 10 }, (_, i) => `A${i + 1}`).join("+");
    const tokens = tokenizeFormulaRefs(formula);
    expect(tokens).toHaveLength(10);
    expect(tokens.map((t) => t.colorIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0, 1]);
  });
});

describe("formatting helpers", () => {
  it("maps colour index to theme variables", () => {
    expect(formulaRefColorVar(0)).toBe("var(--xlsx-ref-1)");
    expect(formulaRefColorVar(9)).toBe("var(--xlsx-ref-2)");
  });

  it("quotes sheet names only when needed", () => {
    expect(quoteSheetName("Sheet1")).toBe("Sheet1");
    expect(quoteSheetName("订单")).toBe("订单");
    expect(quoteSheetName("My Sheet")).toBe("'My Sheet'");
    expect(quoteSheetName("Q1")).toBe("'Q1'");
    expect(quoteSheetName("R2C3")).toBe("'R2C3'");
    expect(quoteSheetName("2024")).toBe("'2024'");
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'");
  });

  it("formats cells, areas, whole columns and whole rows", () => {
    expect(formatRangeRef({ r0: 4, c0: 6, r1: 4, c1: 6 })).toBe("G5");
    expect(formatRangeRef({ r0: 2, c0: 4, r1: 7, c1: 4 })).toBe("E3:E8");
    expect(formatRangeRef({ r0: 0, c0: 0, r1: 1_048_575, c1: 2 })).toBe("A:C");
    expect(formatRangeRef({ r0: 1, c0: 0, r1: 4, c1: 16_383 })).toBe("2:5");
    expect(formatRangeRef({ r0: 0, c0: 0, r1: 0, c1: 0 }, "My Sheet")).toBe("'My Sheet'!A1");
  });

  it("round-trips through the tokenizer", () => {
    const range = { r0: 9, c0: 26, r1: 19, c1: 27 };
    const [token] = tokenizeFormulaRefs(`=${formatRangeRef(range, "Q1")}`);
    expect(token?.range).toEqual(range);
    expect(token?.sheetName).toBe("Q1");
  });
});
