import { describe, expect, it } from "vitest";
import { evaluateSheetFormula } from "./xlsx-formula.mjs";

// 拆分 xlsx-formula.mjs 后，原测试未覆盖的函数分支在这里补回归。
function sheetOf(entries) {
  const values = new Map(Object.entries(entries));
  const maxRow = Math.max(1, ...[...values.keys()].map((key) => Number(key.match(/\d+$/)?.[0] ?? 1)));
  return { name: "S", values, formulas: new Map(), maxRow };
}

const sheet = sheetOf({ A1: "k1", A2: "k2", A3: "k3", B1: "5", B2: "9", B3: "1", C1: "a", D1: "b" });
const run = (formula) => evaluateSheetFormula(formula, sheet, new Map([["S", sheet]]));

describe("formula function library", () => {
  it("lookups: INDEX / MATCH / HLOOKUP", () => {
    expect(run('INDEX(B1:B3,MATCH("k2",A1:A3,0))')).toBe("9");
    expect(run("MATCH(6,B1:B2,1)")).toBe("1");
    expect(run('MATCH("zz",A1:A3,0)')).toBe("#N/A");
    expect(run('HLOOKUP("b",C1:D1,1,FALSE)')).toBe("b");
    expect(run('VLOOKUP("k1",A1:B3,3,FALSE)')).toBe("#REF!");
  });

  it("conditional aggregates and order statistics", () => {
    expect(run('SUMIF(B1:B3,">2")')).toBe("14");
    expect(run('AVERAGEIF(A1:A3,"k*",B1:B3)')).toBe("5");
    expect(run('COUNTIF(A1:A3,"k?")')).toBe("3");
    expect(run("LARGE(B1:B3,1)+SMALL(B1:B3,1)")).toBe("10");
    expect(run("LARGE(B1:B3,4)")).toBe("#NUM!");
    expect(run("SUMPRODUCT(B1:B3,B1:B3)")).toBe("107");
  });

  it("unknown functions leave the value empty", () => {
    expect(run("NOPE(1)")).toBe("");
  });
});
