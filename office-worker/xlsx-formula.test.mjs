import { describe, expect, it } from "vitest";
import { evaluateSheetFormula, evaluateWorkbookFormulas } from "./xlsx-formula.mjs";

function makeSheet(name, entries, formulas = {}) {
  const values = new Map(Object.entries(entries));
  let maxRow = 1;
  for (const key of values.keys()) {
    const row = Number(key.match(/\d+$/)?.[0] ?? 1);
    maxRow = Math.max(maxRow, row);
  }
  return { name, values, formulas: new Map(Object.entries(formulas)), maxRow };
}

function evalOn(formula, sheets) {
  const byName = new Map(sheets.map((sheet) => [sheet.name, sheet]));
  return evaluateSheetFormula(formula, sheets[0], byName);
}

describe("evaluateSheetFormula", () => {
  const data = makeSheet("Data", {
    A1: "2025-01-05",
    A2: "2025-02-10",
    A3: "2025-02-20",
    B1: "10",
    B2: "20",
    B3: "30",
    C1: "x",
    C2: "y",
    C3: "x",
  });

  it("supports COUNTIFS with concatenated DATE criteria", () => {
    const sheet = makeSheet("S", {
      A1: "45658", // 2025-01-01 序列号
      A2: "45700", // 2025-02-12
      A3: "45710",
      B1: "5",
      B2: "7",
      B3: "9",
    });
    expect(
      evalOn('COUNTIFS(A:A,">="&DATE(2025,2,1),A:A,"<"&DATE(2025,3,1))', [sheet]),
    ).toBe("2");
    expect(
      evalOn('SUMIFS(B:B,A:A,">="&DATE(2025,2,1),A:A,"<"&DATE(2025,3,1))', [sheet]),
    ).toBe("16");
    expect(
      evalOn('MAXIFS(B:B,A:A,">="&DATE(2025,2,1),A:A,"<"&DATE(2025,3,1))', [sheet]),
    ).toBe("9");
    expect(
      evalOn('MINIFS(B:B,A:A,">="&DATE(2025,2,1),A:A,"<"&DATE(2025,3,1))', [sheet]),
    ).toBe("7");
  });

  it("supports COUNTA and COUNTBLANK", () => {
    expect(evalOn("COUNTA(A1:C3)", [data])).toBe("9");
    expect(evalOn("COUNTA(A:A)-1", [data])).toBe("2");
    expect(evalOn("COUNTBLANK(A1:A3)", [data])).toBe("0");
  });

  it("propagates errors and lets IFERROR catch them", () => {
    expect(evalOn("1/0", [data])).toBe("#DIV/0!");
    expect(evalOn('IFERROR(1/0,"fallback")', [data])).toBe("fallback");
    expect(evalOn('IFERROR(VLOOKUP("missing",A1:B3,2,FALSE),0)', [data])).toBe("0");
    expect(evalOn('C1/B1', [data])).toBe("#VALUE!");
    expect(evalOn("IFERROR(C1/B1,0)", [data])).toBe("0");
  });

  it("returns #N/A for VLOOKUP miss and value for hit", () => {
    expect(evalOn('VLOOKUP("y",C1:C3,1,FALSE)', [data])).toBe("y");
    expect(evalOn('VLOOKUP("nope",C1:C3,1,FALSE)', [data])).toBe("#N/A");
    expect(evalOn('IFNA(VLOOKUP("nope",C1:C3,1,FALSE),"none")', [data])).toBe("none");
  });

  it("treats SUMIFS over an array expression as #VALUE! (Excel semantics)", () => {
    expect(evalOn('IFERROR(SUMIFS(B:B*2,C:C,"x"),0)', [data])).toBe("0");
  });

  it("supports date component functions on serials and text", () => {
    expect(evalOn("MONTH(A2)", [data])).toBe("2");
    expect(evalOn("YEAR(DATE(2025,3,4))", [data])).toBe("2025");
    expect(evalOn("DAY(DATE(2025,3,4))", [data])).toBe("4");
  });

  it("supports math and text helpers", () => {
    expect(evalOn("ROUND(2.678,1)", [data])).toBe("2.7");
    expect(evalOn("ROUNDDOWN(2.678,1)", [data])).toBe("2.6");
    expect(evalOn("ABS(-3)+INT(2.9)", [data])).toBe("5");
    expect(evalOn("MOD(7,3)", [data])).toBe("1");
    expect(evalOn("2^10", [data])).toBe("1024");
    expect(evalOn("50%", [data])).toBe("0.5");
    expect(evalOn('LEN(TRIM(" ab "))', [data])).toBe("2");
    expect(evalOn('CONCATENATE("a",1,"b")', [data])).toBe("a1b");
    expect(evalOn('LEFT("hello",2)&RIGHT("hello",2)', [data])).toBe("helo");
    expect(evalOn('MID("hello",2,3)', [data])).toBe("ell");
  });

  it("supports AND/OR/NOT and RANK", () => {
    expect(evalOn("IF(AND(1,TRUE),\"y\",\"n\")", [data])).toBe("y");
    expect(evalOn("IF(OR(0,FALSE),\"y\",\"n\")", [data])).toBe("n");
    expect(evalOn("NOT(0)", [data])).toBe("TRUE");
    expect(evalOn("RANK(20,B1:B3)", [data])).toBe("2");
  });

  it("resolves cross-sheet references", () => {
    const other = makeSheet("明细", { A1: "1", A2: "2", A3: "3" });
    expect(evalOn("SUM(明细!A:A)", [data, other])).toBe("6");
  });
});

describe("evaluateWorkbookFormulas", () => {
  it("converges when formulas depend on later-evaluated cells", () => {
    // F6 依赖 F7~F8（后算），G6=F6/SUM(F6:F8) 首轮基于不完整数据，需收敛覆盖。
    const sheet = makeSheet(
      "S",
      { A1: "10", A2: "20", A3: "30" },
      {
        G6: "F6/SUM(F6:F8)",
        F6: "SUM(A1:A1)",
        F7: "SUM(A2:A2)",
        F8: "SUM(A3:A3)",
      },
    );
    evaluateWorkbookFormulas([sheet]);
    expect(sheet.values.get("F6")).toBe("10");
    expect(Number(sheet.values.get("G6"))).toBeCloseTo(10 / 60, 10);
  });

  it("does not overwrite cached values from the file", () => {
    const sheet = makeSheet("S", { A1: "cached" }, { A1: "1+1" });
    evaluateWorkbookFormulas([sheet]);
    expect(sheet.values.get("A1")).toBe("cached");
  });
});
