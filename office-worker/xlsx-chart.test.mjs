import { describe, expect, it } from "vitest";
import { conditionalFormats, readDxfs } from "./xlsx-chart.mjs";
import { shiftFormulaRefs } from "./xlsx-formula.mjs";

function makeSheet(entries) {
  const values = new Map(Object.entries(entries));
  let maxRow = 1;
  for (const key of values.keys()) {
    maxRow = Math.max(maxRow, Number(key.match(/\d+$/)?.[0] ?? 1));
  }
  return { name: "S", values, formulas: new Map(), maxRow };
}

function context(sheet, dxfs) {
  return { dxfs, sheet, byName: new Map([[sheet.name, sheet]]) };
}

const GREEN_DXF = { bold: true, italic: null, color: "#006100", backgroundColor: "#C6EFCE" };

describe("readDxfs", () => {
  it("parses font and fill from dxf entries", () => {
    const xml =
      '<styleSheet><dxfs count="1"><dxf><font><b val="1"/><color rgb="00006100"/></font>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="00C6EFCE"/></patternFill></fill></dxf></dxfs></styleSheet>';
    expect(readDxfs(xml)).toEqual([GREEN_DXF]);
  });

  it("returns empty list when dxfs section is absent", () => {
    expect(readDxfs("<styleSheet/>")).toEqual([]);
  });
});

describe("conditionalFormats boolean rules", () => {
  it("evaluates expression rules with relative reference shifting", () => {
    const xml =
      '<worksheet><conditionalFormatting sqref="K2:K4"><cfRule type="expression" dxfId="0">' +
      "<formula>K2&gt;20000</formula></cfRule></conditionalFormatting></worksheet>";
    const sheet = makeSheet({ K2: "5000", K3: "34832.16", K4: "20016.99" });
    const [rule] = conditionalFormats(xml, context(sheet, [GREEN_DXF]));
    expect(rule).toMatchObject({ kind: "cell_style", refs: ["K3", "K4"], dxf: GREEN_DXF });
  });

  it("evaluates cellIs between and text rules", () => {
    const xml =
      '<worksheet><conditionalFormatting sqref="A1:A3"><cfRule type="cellIs" operator="between" dxfId="0">' +
      "<formula>10</formula><formula>20</formula></cfRule></conditionalFormatting>" +
      '<conditionalFormatting sqref="B1:B3"><cfRule type="containsText" text="急" dxfId="0"/>' +
      "</conditionalFormatting></worksheet>";
    const sheet = makeSheet({
      A1: "5",
      A2: "15",
      A3: "20",
      B1: "紧急配送",
      B2: "普通",
      B3: "加急",
    });
    const rules = conditionalFormats(xml, context(sheet, [GREEN_DXF]));
    expect(rules[0]?.refs).toEqual(["A2", "A3"]);
    expect(rules[1]?.refs).toEqual(["B1", "B3"]);
  });

  it("skips boolean rules without context or matching dxf", () => {
    const xml =
      '<worksheet><conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="9">' +
      "<formula>A1&gt;0</formula></cfRule></conditionalFormatting></worksheet>";
    expect(conditionalFormats(xml)).toEqual([]);
    expect(conditionalFormats(xml, context(makeSheet({ A1: "1" }), []))).toEqual([]);
  });
});

describe("shiftFormulaRefs", () => {
  it("shifts relative references and keeps absolute ones", () => {
    expect(shiftFormulaRefs("K2>20000", 3, 0)).toBe("K5>20000");
    expect(shiftFormulaRefs("$K$2+K2", 3, 1)).toBe("$K$2+L5");
    expect(shiftFormulaRefs("SUM(A1:B2)", 1, 1)).toBe("SUM(B2:C3)");
  });

  it("leaves string literals untouched", () => {
    expect(shiftFormulaRefs('IF(A1="K2","K2",B1)', 1, 0)).toBe('IF(A2="K2","K2",B2)');
  });

  it("does not shift sheet names that look like cell refs, quoted or not", () => {
    expect(shiftFormulaRefs("Q1!A1+'My Sheet'!B2", 1, 1)).toBe("Q1!B2+'My Sheet'!C3");
    expect(shiftFormulaRefs("'Q1 2024'!A1", 1, 0)).toBe("'Q1 2024'!A2");
  });
});
