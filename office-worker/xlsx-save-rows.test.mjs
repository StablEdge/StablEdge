import { describe, expect, it } from "vitest";
import { parseCellInput } from "./xlsx-range-input.mjs";
import { rewriteSheetRows, withCachedValue } from "./xlsx-save-rows.mjs";

const HEAD = '<worksheet><dimension ref="A1:C3"/><sheetData>';
const TAIL = "</sheetData><mergeCells count=\"0\"/></worksheet>";
const ROW1 = '<row r="1" spans="1:3"><c r="A1" s="2"><v>1</v></c><c r="B1"><f>A1*2</f><v>2</v></c></row>';
const ROW2 = '<row r="2"><c r="A2" t="s"><v>0</v></c></row>';
const ROW3 = '<row r="3" ht="20" customHeight="1"><c r="C3"><v>9</v></c></row>';

function edits(spec) {
  const map = new Map();
  for (const [row, cols] of Object.entries(spec)) {
    map.set(Number(row), new Map(Object.entries(cols).map(([col, text]) => [Number(col), parseCellInput(text)])));
  }
  return map;
}

function cached(spec) {
  const map = new Map();
  for (const [row, cols] of Object.entries(spec)) map.set(Number(row), new Map(Object.entries(cols).map(([c, v]) => [Number(c), v])));
  return map;
}

describe("rewriteSheetRows", () => {
  it("只改写被改到的行，其余行和表尾字节不变", () => {
    const xml = `${HEAD}${ROW1}${ROW2}${ROW3}${TAIL}`;
    const result = rewriteSheetRows(xml, { edits: edits({ 2: { 0: "hello", 2: "5" } }) });
    expect(result.changed).toBe(true);
    expect(result.formulaTouched).toBe(false);
    expect(result.xml).toBe(
      `${HEAD}${ROW1}<row r="2"><c r="A2" t="inlineStr"><is><t xml:space="preserve">hello</t></is></c><c r="C2"><v>5</v></c></row>${ROW3}${TAIL}`,
    );
  });

  it("保留样式、去掉 spans；清空无样式格直接删掉，有样式的留空格", () => {
    const xml = `${HEAD}${ROW1}${TAIL}`;
    const result = rewriteSheetRows(xml, { edits: edits({ 1: { 0: "", 1: "" } }) });
    expect(result.xml).toBe(`${HEAD}<row r="1"><c r="A1" s="2"/></row>${TAIL}`);
    expect(result.formulaTouched).toBe(true);
  });

  it("新行按行号插入，dimension 只放大", () => {
    const xml = `${HEAD}${ROW1}${ROW3}${TAIL}`;
    const result = rewriteSheetRows(xml, { edits: edits({ 2: { 1: "TRUE" }, 5: { 4: "#N/A" } }) });
    expect(result.xml).toBe(
      '<worksheet><dimension ref="A1:E5"/><sheetData>' +
        `${ROW1}<row r="2"><c r="B2" t="b"><v>1</v></c></row>${ROW3}` +
        '<row r="5"><c r="E5" t="e"><v>#N/A</v></c></row>' +
        TAIL,
    );
  });

  it("空的 sheetData 自闭合也能写", () => {
    const result = rewriteSheetRows("<worksheet><sheetData/></worksheet>", { edits: edits({ 1: { 0: "=1+1" } }) });
    expect(result.xml).toBe('<worksheet><sheetData><row r="1"><c r="A1"><f>1+1</f></c></row></sheetData></worksheet>');
  });

  it("编辑的公式和被波及的公式写新缓存值，结果相同不改", () => {
    const xml = `${HEAD}${ROW1}${TAIL}`;
    const result = rewriteSheetRows(xml, {
      edits: edits({ 1: { 0: "4", 2: "=B1+1" } }),
      cached: cached({ 1: { 1: "8", 2: "9" } }),
    });
    expect(result.xml).toBe(
      `${HEAD}<row r="1"><c r="A1" s="2"><v>4</v></c><c r="B1"><f>A1*2</f><v>8</v></c><c r="C1"><f>B1+1</f><v>9</v></c></row>${TAIL}`,
    );
    const same = rewriteSheetRows(xml, { cached: cached({ 1: { 1: "2.0000000000001" } }) });
    expect(same).toEqual({ xml, changed: false, formulaTouched: false });
  });

  it("覆盖共享公式主格时把同组从属格展开成显式公式", () => {
    const xml =
      "<worksheet><sheetData>" +
      '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2</f><v>2</v></c></row>' +
      '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>4</v></c></row>' +
      '<row r="3"><c r="B3"><f t="shared" si="0"/><v>0</v></c></row>' +
      '<row r="4"><c r="B4"><f t="shared" si="1"/><v>0</v></c></row>' +
      "</sheetData></worksheet>";
    const result = rewriteSheetRows(xml, { edits: edits({ 1: { 1: "7" } }) });
    expect(result.xml).toBe(
      "<worksheet><sheetData>" +
        '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>7</v></c></row>' +
        '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f>A2*2</f><v>4</v></c></row>' +
        '<row r="3"><c r="B3"><f>A3*2</f><v>0</v></c></row>' +
        '<row r="4"><c r="B4"><f t="shared" si="1"/><v>0</v></c></row>' +
        "</sheetData></worksheet>",
    );
  });

  it("没写 r 的行和格子按顺序推算，改写时补上 r", () => {
    const xml = "<worksheet><sheetData><row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row></sheetData></worksheet>";
    const result = rewriteSheetRows(xml, { edits: edits({ 2: { 1: "x" } }) });
    expect(result.xml).toBe(
      "<worksheet><sheetData><row><c><v>1</v></c><c><v>2</v></c></row>" +
        '<row r="2"><c r="A2"><v>3</v></c><c r="B2" t="inlineStr"><is><t xml:space="preserve">x</t></is></c></row>' +
        "</sheetData></worksheet>",
    );
  });

  it("withCachedValue 处理自闭合的共享从属和类型", () => {
    expect(withCachedValue('<c r="B2" t="str"><f t="shared" si="0"/><v>a</v></c>', "3")).toBe(
      '<c r="B2"><f t="shared" si="0"/><v>3</v></c>',
    );
    expect(withCachedValue('<c r="B2"><f>X</f></c>', "TRUE")).toBe('<c r="B2" t="b"><f>X</f><v>1</v></c>');
    expect(withCachedValue('<c r="B2"><f>X</f></c>', "a<b")).toBe('<c r="B2" t="str"><f>X</f><v>a&lt;b</v></c>');
    expect(withCachedValue('<c r="B2"><v>1</v></c>', "3")).toBe('<c r="B2"><v>1</v></c>');
  });
});
