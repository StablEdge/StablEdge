import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import {
  INPUT_KIND,
  buildInputCellXml,
  inputOfCell,
  inputTextOf,
  normalizeFormulaBody,
  parseCellInput,
  parseLegacyInput,
  parseRange,
  rangeInputCells,
  rangeText,
} from "./xlsx-range-input.mjs";

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
}

describe("parseCellInput：照 Excel 的录入规则", () => {
  it.each([
    ["", { kind: INPUT_KIND.EMPTY }],
    ["'001", { kind: INPUT_KIND.TEXT, text: "001" }],
    ["' =x", { kind: INPUT_KIND.TEXT, text: " =x" }],
    ["=", { kind: INPUT_KIND.TEXT, text: "=" }],
    ["=sum(a1:b2)", { kind: INPUT_KIND.FORMULA, formula: "SUM(A1:B2)" }],
    ["true", { kind: INPUT_KIND.BOOL, value: true }],
    [" FALSE ", { kind: INPUT_KIND.BOOL, value: false }],
    ["#n/a", { kind: INPUT_KIND.ERROR, code: "#N/A" }],
    [" 1.50 ", { kind: INPUT_KIND.NUMBER, text: "1.5" }],
    ["-.5e2", { kind: INPUT_KIND.NUMBER, text: "-50" }],
    ["12 箱", { kind: INPUT_KIND.TEXT, text: "12 箱" }],
  ])("%j", (raw, expected) => {
    expect(parseCellInput(raw)).toEqual(expected);
  });

  it("旧 op 口径不认单引号和布尔", () => {
    expect(parseLegacyInput("'001")).toEqual({ kind: INPUT_KIND.TEXT, text: "'001" });
    expect(parseLegacyInput("TRUE")).toEqual({ kind: INPUT_KIND.TEXT, text: "TRUE" });
    expect(parseLegacyInput("=a1")).toEqual({ kind: INPUT_KIND.FORMULA, formula: "a1" });
  });
});

describe("normalizeFormulaBody", () => {
  it("引用和函数名转大写，字符串和带引号的表名不动", () => {
    expect(normalizeFormulaBody(`if(a1>0,"ok a1",'my Sheet'!b2)&log10($c$3)+sum(d:d)`)).toBe(
      `IF(A1>0,"ok a1",'my Sheet'!B2)&LOG10($C$3)+SUM(D:D)`,
    );
  });
});

describe("inputOfCell：还原成再输一遍能得到同样结果的文本", () => {
  it.each([
    [null, ""],
    [{ v: "5", t: "n" }, "5"],
    [{ v: "001", t: "s" }, "'001"],
    [{ v: "'x", t: "s" }, "''x"],
    [{ v: "=1", t: "s" }, "'=1"],
    [{ v: "TRUE", t: "s" }, "'TRUE"],
    [{ v: "hello", t: "s" }, "hello"],
    [{ v: "1", t: "b" }, "TRUE"],
    [{ v: "#DIV/0!", t: "e" }, "#DIV/0!"],
    [{ v: "3", t: "n", f: "A1+2" }, "=A1+2"],
  ])("%j → %j", (cell, expected) => {
    expect(inputOfCell(cell)).toBe(expected);
  });

  it("parseCellInput 和 inputTextOf 互逆", () => {
    for (const raw of ["'001", "=A1", "TRUE", "#N/A", "42", "文字", ""]) {
      expect(parseCellInput(inputTextOf(parseCellInput(raw)))).toEqual(parseCellInput(raw));
    }
  });
});

describe("区间", () => {
  it("parseRange / rangeText 往返，倒着写也行", () => {
    expect(parseRange("d10:b2")).toEqual({ minRow: 2, maxRow: 10, minCol: 1, maxCol: 3 });
    expect(rangeText(parseRange("B2"))).toBe("B2");
    expect(rangeText(parseRange("D10:B2"))).toBe("B2:D10");
  });

  it("地址不合法抛 OFFICE_CELL_REF_INVALID", () => {
    expect(codeOf(() => parseRange("A0"))).toBe(OFFICE_WORKER_ERROR.CELL_REF_INVALID);
    expect(codeOf(() => parseRange("A1:B2:C3"))).toBe(OFFICE_WORKER_ERROR.CELL_REF_INVALID);
  });

  it("values 与区间同尺寸逐格对应，1×1 填满，尺寸不符抛 OFFICE_OP_INVALID", () => {
    const range = parseRange("A1:B2");
    expect([...rangeInputCells(range, [["1", "2"], ["3", "4"]])].map((cell) => cell.text)).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect([...rangeInputCells(range, [["x"]])].map((cell) => `${cell.r}:${cell.c}:${cell.text}`)).toEqual([
      "1:0:x",
      "1:1:x",
      "2:0:x",
      "2:1:x",
    ]);
    expect(codeOf(() => [...rangeInputCells(range, [["1", "2"]])])).toBe(OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("buildInputCellXml", () => {
  it("各类型写成对应的 <c>，空值有样式时留空格子", () => {
    expect(buildInputCellXml("A1", parseCellInput("TRUE"), 2)).toBe('<c r="A1" s="2" t="b"><v>1</v></c>');
    expect(buildInputCellXml("A1", parseCellInput("#N/A"), null)).toBe('<c r="A1" t="e"><v>#N/A</v></c>');
    expect(buildInputCellXml("A1", parseCellInput("=A2<3"), null)).toBe('<c r="A1"><f>A2&lt;3</f></c>');
    expect(buildInputCellXml("A1", parseCellInput("'001"), null)).toBe(
      '<c r="A1" t="inlineStr"><is><t xml:space="preserve">001</t></is></c>',
    );
    expect(buildInputCellXml("A1", parseCellInput(""), 3)).toBe('<c r="A1" s="3"/>');
    expect(buildInputCellXml("A1", parseCellInput(""), null)).toBe("");
  });
});
