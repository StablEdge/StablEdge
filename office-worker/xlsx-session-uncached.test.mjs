import { describe, expect, it } from "vitest";

import { createSessionAdapter } from "./xlsx-draft-adapter.mjs";
import { XlsxDraft } from "./xlsx-draft.mjs";
import { createSessionRecord, sheetSourceSlots } from "./xlsx-session-core.mjs";
import { readRange, sheetData } from "./xlsx-session-sheet.mjs";
import { bufferSource } from "./xlsx-session-source.mjs";
import {
  MAX_UNCACHED_DEPTH,
  UNSUPPORTED_FORMULA_RESULT,
  readWithUncachedSources,
  takeMissingUncachedSources,
} from "./xlsx-session-uncached.mjs";

// U-13：openpyxl 生成的表只写 <f> 不写 <v>，预览要自己算；有缓存值的照旧。
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const DATA_PATH = "xl/worksheets/sheet1.xml";
const SUMMARY_PATH = "xl/worksheets/sheet2.xml";
const CHAIN_LENGTH = MAX_UNCACHED_DEPTH * 4;

const sheetXml = (rows) => `<worksheet ${NS}><sheetData>${rows.join("")}</sheetData></worksheet>`;

const DATA_XML = sheetXml([
  '<row r="1"><c r="A1" t="inlineStr"><is><t>月份</t></is></c><c r="B1" t="inlineStr"><is><t>收入</t></is></c></row>',
  '<row r="2"><c r="B2"><v>120</v></c></row>',
  '<row r="3"><c r="B3"><v>138</v></c></row>',
  '<row r="4"><c r="B4"><f>SUM(B2:B3)</f></c></row>',
  '<row r="5"><c r="B5"><f>B4*2</f><v></v></c></row>',
  '<row r="6"><c r="B6"><f>NOSUCHFUNCTION(B2)</f></c></row>',
  '<row r="7"><c r="B7"><f>SUM(B2:B3)</f><v>1</v></c></row>',
  '<row r="8"><c r="B8"><f>汇总!A1+1</f></c></row>',
  '<row r="9"><c r="C9"><f>C10</f></c></row>',
  '<row r="10"><c r="C10"><f>C9</f></c></row>',
]);

const SUMMARY_XML = sheetXml(['<row r="1"><c r="A1"><f>数据!B4</f></c></row>']);

/** 累计列：D1 = 1，D2..Dn 依次 = 上一格 + 1，都没缓存值，链比递归上限长得多。 */
const CHAIN_XML = sheetXml(
  Array.from({ length: CHAIN_LENGTH }, (_, i) =>
    i === 0 ? '<row r="1"><c r="D1"><v>1</v></c></row>' : `<row r="${i + 1}"><c r="D${i + 1}"><f>D${i}+1</f></c></row>`,
  ),
);

/** 不带 zip 的真会话：表 XML 放进覆盖表，loaded 里的表直接备好 source。 */
function makeSession(parts, loaded) {
  const sheets = [
    { sheetId: "1", name: "数据", path: DATA_PATH, index: 0 },
    { sheetId: "2", name: "汇总", path: SUMMARY_PATH, index: 1 },
  ];
  const session = createSessionRecord({ path: "demo.xlsx", fileHash: "h", zip: null, sheets, styles: [], meta: {}, tmpDir: "" });
  for (const [path, xml] of Object.entries(parts)) session.parts.set(path, Buffer.from(xml, "utf8"));
  for (const sheetId of loaded) {
    const sheet = sheets.find((item) => item.sheetId === sheetId);
    sheetSourceSlots(session).set(sheetId, { source: bufferSource(session.parts.get(sheet.path)) });
  }
  return session;
}

function cellAt(rows, r, c) {
  return rows.find((row) => row.r === r)?.cells.find((cell) => cell.c === c);
}

const fullRange = (r1) => ({ r0: 0, c0: 0, r1, c1: 5 });

describe("无缓存值的公式现算（U-13）", () => {
  it("没有 <v> 或 <v> 为空的公式按引擎算出显示值，依赖链也算；有缓存值的不重算", () => {
    const session = makeSession({ [DATA_PATH]: DATA_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1", "2"]);
    const rows = readRange(session, "1", fullRange(9));
    expect(cellAt(rows, 3, 1)).toMatchObject({ t: "n", v: "258", n: 258, f: "SUM(B2:B3)" });
    expect(cellAt(rows, 4, 1)).toMatchObject({ t: "n", v: "516", n: 516, f: "B4*2" });
    expect(cellAt(rows, 6, 1)).toMatchObject({ t: "n", v: "1", n: 1 });
    expect(cellAt(rows, 7, 1)).toMatchObject({ t: "n", v: "259" });
  });

  it("引擎不支持的函数显示成错误格，不显示成空", () => {
    const session = makeSession({ [DATA_PATH]: DATA_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1", "2"]);
    const cell = cellAt(readRange(session, "1", fullRange(9)), 5, 1);
    expect(cell).toMatchObject({ t: UNSUPPORTED_FORMULA_RESULT.t, v: UNSUPPORTED_FORMULA_RESULT.v, f: "NOSUCHFUNCTION(B2)" });
  });

  it("循环引用不卡死、不抛错", () => {
    const session = makeSession({ [DATA_PATH]: DATA_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1", "2"]);
    const rows = readRange(session, "1", fullRange(9));
    expect(cellAt(rows, 8, 2)?.f).toBe("C10");
    expect(cellAt(rows, 9, 2)?.f).toBe("C9");
  });

  it("跨表引用的表还没加载：先记下待加载，入口加载后重读出正确值", async () => {
    const session = makeSession({ [DATA_PATH]: DATA_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1"]);
    expect(cellAt(readRange(session, "1", fullRange(9)), 7, 1)?.v).toBe(UNSUPPORTED_FORMULA_RESULT.v);
    expect(takeMissingUncachedSources(session)).toEqual(["2"]);

    const rows = await readWithUncachedSources(session, () => readRange(session, "1", fullRange(9)));
    expect(cellAt(rows, 7, 1)).toMatchObject({ t: "n", v: "259" });
    expect(takeMissingUncachedSources(session)).toEqual([]);
  });

  it("比递归上限长的累计列从中间读也能算对", () => {
    const session = makeSession({ [DATA_PATH]: CHAIN_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1", "2"]);
    const last = CHAIN_LENGTH - 1;
    const rows = readRange(session, "1", { r0: last, c0: 3, r1: last, c1: 3 });
    expect(cellAt(rows, last, 3)).toMatchObject({ t: "n", v: String(CHAIN_LENGTH) });
  });

  it("sheetData：baseCell 仍是文件原样，computedCell 与取值表带现算值；草稿引擎取值也用现算值", () => {
    const session = makeSession({ [DATA_PATH]: DATA_XML, [SUMMARY_PATH]: SUMMARY_XML }, ["1", "2"]);
    const data = sheetData(session, "1");
    expect(data.baseCell(3, 1)).toMatchObject({ v: "", f: "SUM(B2:B3)" });
    expect(data.computedCell(3, 1)).toMatchObject({ v: "258", t: "n" });
    expect(data.values.get("B5")).toBe("516");

    const draft = new XlsxDraft(createSessionAdapter(session, sheetData));
    expect(draft.valueAt("1", 4, 1)).toBe("258");
  });
});
