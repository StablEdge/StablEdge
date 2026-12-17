import { describe, expect, it } from "vitest";

import { applyDraftOps, readDraftCell } from "./xlsx-draft-ops.mjs";
import { memorySession, rangeOp } from "./xlsx-draft.test-helper.mjs";
import { createPartsCellReader, isDate1904Workbook } from "./xlsx-save-read-cell.mjs";

const SHEET_PART = "xl/worksheets/sheet1.xml";

function fakeParts(files) {
  const store = new Map(Object.entries(files));
  return {
    read: (name) => store.get(name) ?? null,
    write: (name, xml) => store.set(name, xml),
    sheetPart: (sheetId) => (sheetId === "1" ? SHEET_PART : null),
  };
}

const STYLES = `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;

describe("xlsx-save-read-cell", () => {
  it("date1904 只认 workbookPr 上的 1 / true", () => {
    expect(isDate1904Workbook('<workbook><workbookPr date1904="1"/></workbook>')).toBe(true);
    expect(isDate1904Workbook('<workbook><workbookPr date1904="true" /></workbook>')).toBe(true);
    expect(isDate1904Workbook("<workbook><workbookPr/></workbook>")).toBe(false);
    expect(isDate1904Workbook(null)).toBe(false);
  });

  it("从部件读格：共享串、日期格式、共享公式子格展开；改了部件 invalidate 后读新值", () => {
    const sheet = (a1) =>
      `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>45000</v></c></row>` +
      `<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">B1+1</f><v>2</v></c></row>` +
      `<row r="3"><c r="A3"><f t="shared" si="0"/><v>3</v></c><c r="C3"><v>${a1}</v></c></row></sheetData></worksheet>`;
    const parts = fakeParts({
      [SHEET_PART]: sheet(7),
      "xl/sharedStrings.xml": "<sst><si><t>标题</t></si></sst>",
      "xl/styles.xml": STYLES,
    });
    const reader = createPartsCellReader(parts);
    expect(reader.readCell("1", 0, 0)).toMatchObject({ t: "s", v: "标题" });
    expect(reader.readCell("1", 0, 1)).toMatchObject({ t: "d", n: 45000, s: 1 });
    expect(reader.readCell("1", 2, 0)).toMatchObject({ f: "B2+1", n: 3 });
    expect(reader.readCell("1", 5, 5)).toBeNull();
    expect(reader.readCell("9", 0, 0)).toBeNull();
    parts.write(SHEET_PART, sheet(8));
    expect(reader.readCell("1", 2, 2)).toMatchObject({ n: 7 });
    reader.invalidate();
    expect(reader.readCell("1", 2, 2)).toMatchObject({ n: 8 });
  });
});

describe("readDraftCell（会话里处理器的 readCell）", () => {
  it("草稿有覆盖用覆盖，清空为 null，否则读文件；数字给 n", () => {
    const { draft } = memorySession({ S: { A1: { v: "5", t: "n" }, B1: { v: "x", t: "s" } } });
    expect(readDraftCell(draft, "1", 0, 0)).toMatchObject({ t: "n", v: "5", n: 5 });
    applyDraftOps(draft, [rangeOp("1", "A1:B1", [["7", ""]])]);
    expect(readDraftCell(draft, "1", 0, 0)).toMatchObject({ n: 7 });
    expect(readDraftCell(draft, "1", 0, 1)).toBeNull();
    expect(readDraftCell(draft, "1", 3, 3)).toBeNull();
  });

  it("xlsx_fill_range 在草稿里按 readCell 读源格填序列", () => {
    const { draft } = memorySession({ S: { A1: { v: "1", t: "n" }, A2: { v: "2", t: "n" } } });
    const op = { kind: "xlsx_fill_range", sheet_id: "1", source: "A1:A2", target: "A1:A4" };
    const { inverse } = applyDraftOps(draft, [op]);
    expect(readDraftCell(draft, "1", 3, 0)).toMatchObject({ n: 4 });
    expect(inverse).toHaveLength(1);
  });
});
