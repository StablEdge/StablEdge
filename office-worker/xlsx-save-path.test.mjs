import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { memoryAdapter, rangeOp } from "./xlsx-draft.test-helper.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp } from "./xlsx-op-registry.mjs";
import { hasPathSaveDeps, saveXlsxByPath } from "./xlsx-save-path.mjs";
import { applyXlsxChangeSet } from "./xlsx-write.mjs";
import { memoryZipReader } from "./zip-write.test-helper.mjs";

const dir = mkdtempSync(join(tmpdir(), "xlsx-save-path-test-"));
mkdirSync(join(dir, "save"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const WORKSHEET_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const CALC_CHAIN_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain";

const PARTS = {
  "[Content_Types].xml":
    '<Types><Override PartName="/xl/workbook.xml" ContentType="wb"/><Override PartName="/xl/calcChain.xml" ContentType="cc"/></Types>',
  "xl/workbook.xml": `<workbook ${NS} ${REL_NS}><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/><sheet name="Sheet2" sheetId="2" r:id="rId2"/></sheets><calcPr calcId="191029"/></workbook>`,
  "xl/_rels/workbook.xml.rels":
    `<Relationships><Relationship Id="rId1" Type="${WORKSHEET_REL}" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${WORKSHEET_REL}" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="${CALC_CHAIN_REL}" Target="calcChain.xml"/></Relationships>`,
  "xl/worksheets/sheet1.xml": `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>A1*2</f><v>2</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><f>Sheet1!B1+1</f><v>3</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet3.xml": `<worksheet ${NS}><sheetData/></worksheet>`,
  "xl/calcChain.xml": '<calcChain><c r="B1" i="1"/><c r="A1" i="2"/></calcChain>',
  "xl/styles.xml": "<styleSheet>" + "<xf/>".repeat(500) + "</styleSheet>",
};

const BASE = {
  Sheet1: { A1: { v: "1", t: "n" }, B1: { v: "2", t: "n", f: "A1*2" } },
  Sheet2: { A1: { v: "3", t: "n", f: "Sheet1!B1+1" } },
};

async function fixture() {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(PARTS)) zip.file(name, data, { createFolders: false });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** 测试用结构类 op：把 Sheet1!A1 改成 7，声明 recalcAfter。 */
const MOVES_VALUES = "xlsx_test_moves_values";
registerXlsxOp({
  kind: MOVES_VALUES,
  scope: XLSX_OP_SCOPE.PARTS,
  recalcAfter: true,
  apply(parts) {
    const name = "xl/worksheets/sheet1.xml";
    parts.write(name, parts.read(name).replace('<c r="A1"><v>1</v></c>', '<c r="A1"><v>7</v></c>'));
    return { layoutChanged: [], sheetsChanged: false };
  },
});
const AFTER_MOVE = {
  Sheet1: { A1: { v: "7", t: "n" }, B1: { v: "2", t: "n", f: "A1*2" } },
  Sheet2: { A1: { v: "3", t: "n", f: "Sheet1!B1+1" } },
};

let seq = 0;
/** openZip / openAdapter 认路径：in.xlsx 是夹具，其余是写好的输出（刷新公式缓存时会再开一次）。 */
async function save(ops, { base = BASE, after = base, failOutput = false } = {}) {
  const source = await fixture();
  seq += 1;
  const outputPath = join(dir, "save", `out-${seq}.xlsx`);
  const opened = [];
  const deps = {
    openZip: (path) => memoryZipReader(path === "in.xlsx" ? source : readFileSync(path)),
    openAdapter: (path, options) => {
      opened.push({ path, ...options });
      if (path !== "in.xlsx" && failOutput) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, "stub");
      return { adapter: memoryAdapter(path === "in.xlsx" ? base : after), close() {} };
    },
  };
  const result = await saveXlsxByPath({ xlsx_path: "in.xlsx", output_path: outputPath, change_set: { ops } }, deps);
  const written = readFileSync(outputPath);
  const zip = await JSZip.loadAsync(written);
  const text = async (name) => (await zip.file(name)?.async("string")) ?? null;
  return { result, text, source: memoryZipReader(source), after: memoryZipReader(written), opened, outputPath };
}

describe("saveXlsxByPath", () => {
  it("改一格：只重写改到的表，波及的公式换缓存值，没改的部件原样拷贝", async () => {
    const { result, text, source, after, opened } = await save([rangeOp("Sheet1", "A1", [["5"]])]);
    expect(opened).toEqual([{ path: "in.xlsx", tmpDir: dir }]);
    expect(await text("xl/worksheets/sheet1.xml")).toBe(
      `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><v>5</v></c><c r="B1"><f>A1*2</f><v>10</v></c></row></sheetData></worksheet>`,
    );
    expect(await text("xl/worksheets/sheet2.xml")).toBe(
      `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><f>Sheet1!B1+1</f><v>11</v></c></row></sheetData></worksheet>`,
    );
    expect(await text("xl/calcChain.xml")).toBeNull();
    expect(await text("xl/workbook.xml")).toContain('<calcPr fullCalcOnLoad="1" calcId="191029"/>');
    expect(await text("xl/_rels/workbook.xml.rels")).not.toContain("calcChain");
    expect(await text("[Content_Types].xml")).not.toContain("calcChain");
    for (const name of ["xl/styles.xml", "xl/worksheets/sheet3.xml"]) {
      expect(after.rawData(name).equals(source.rawData(name))).toBe(true);
    }
    expect(result.copied_parts).toBe(2);
    expect(result.rewritten_parts.sort()).toEqual([
      "[Content_Types].xml",
      "xl/_rels/workbook.xml.rels",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
  });

  it("只改纯值、不牵连公式时不动 workbook 和 calcChain", async () => {
    const { result, text } = await save([rangeOp("2", "C5", [["备注"]])]);
    expect(await text("xl/worksheets/sheet2.xml")).toContain(
      '<row r="5"><c r="C5" t="inlineStr"><is><t xml:space="preserve">备注</t></is></c></row>',
    );
    expect(await text("xl/calcChain.xml")).not.toBeNull();
    expect(result.rewritten_parts).toEqual(["xl/worksheets/sheet2.xml"]);
  });

  it("结构类 op 和改值混着来时严格保序，不算缓存值、交给 Excel 重算", async () => {
    const { text, opened } = await save([
      { kind: "xlsx_add_sheet", name: "新表" },
      rangeOp("新表", "A1", [["1"]]),
      { kind: "xlsx_delete_sheet", sheet_id: "Sheet2" },
    ]);
    expect(opened).toEqual([]);
    const workbook = await text("xl/workbook.xml");
    expect(workbook).toContain('name="新表"');
    expect(workbook).not.toContain('name="Sheet2"');
    expect(workbook).toContain('fullCalcOnLoad="1"');
    expect(await text("xl/worksheets/sheet2.xml")).toBeNull();
    expect(await text("xl/worksheets/sheet4.xml")).toContain('<row r="1"><c r="A1"><v>1</v></c></row>');
  });

  it("结构类 op 声明 recalcAfter：在写好的文件上重算全簿公式缓存值", async () => {
    const { result, text, opened, outputPath } = await save([{ kind: MOVES_VALUES }], { after: AFTER_MOVE });
    expect(opened).toEqual([{ path: outputPath, tmpDir: dir }]);
    expect(await text("xl/worksheets/sheet1.xml")).toBe(
      `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><v>7</v></c><c r="B1"><f>A1*2</f><v>14</v></c></row></sheetData></worksheet>`,
    );
    expect(await text("xl/worksheets/sheet2.xml")).toContain("<f>Sheet1!B1+1</f><v>15</v>");
    expect(await text("xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
    expect(result.rewritten_parts).toContain("xl/worksheets/sheet2.xml");
    expect(result.bytes).toBe(readFileSync(outputPath).length);
    expect(readdirSync(join(dir, "save")).filter((name) => name.endsWith(".recalc"))).toEqual([]);
  });

  it("重算报错时保留原输出（带 fullCalcOnLoad），不留临时文件", async () => {
    const { text } = await save([{ kind: MOVES_VALUES }], { after: AFTER_MOVE, failOutput: true });
    expect(await text("xl/worksheets/sheet1.xml")).toContain("<f>A1*2</f><v>2</v>");
    expect(await text("xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
    expect(readdirSync(join(dir, "save")).filter((name) => name.endsWith(".recalc"))).toEqual([]);
  });

  it("没声明 recalcAfter 的结构类 op 不重算", async () => {
    const { opened } = await save([{ kind: "xlsx_add_sheet", name: "另一张" }]);
    expect(opened).toEqual([]);
  });

  it("没注入依赖时直接调报 OFFICE_OP_UNSUPPORTED", async () => {
    expect(hasPathSaveDeps()).toBe(false);
    await expect(saveXlsxByPath({ xlsx_path: "a", output_path: "b", change_set: { ops: [] } })).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
    });
  });

  it("出错的 op 带下标，不写输出", async () => {
    await expect(save([rangeOp("Sheet1", "A1", [["1"]]), rangeOp("没有这张表", "A1", [["1"]])])).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.SHEET_NOT_FOUND,
      message: expect.stringMatching(/^ops\[1\]: /),
    });
  });
});

describe("applyXlsxChangeSet 的按路径入参", () => {
  it("base64 和路径混用、只给一半路径都是 OFFICE_OP_INVALID", async () => {
    for (const params of [
      { xlsx_base64: "", xlsx_path: "a", output_path: "b" },
      { xlsx_path: "a" },
      { output_path: "b" },
    ]) {
      await expect(applyXlsxChangeSet({ ...params, change_set: { ops: [] } })).rejects.toMatchObject({
        code: OFFICE_WORKER_ERROR.OP_INVALID,
      });
    }
  });

  it("批 1 依赖没注入时整份重写、写到 output_path", async () => {
    const input = join(dir, "fallback-in.xlsx");
    const output = join(dir, "save", "fallback-out.xlsx");
    writeFileSync(input, await fixture());
    const result = await applyXlsxChangeSet({
      xlsx_path: input,
      output_path: output,
      change_set: { ops: [rangeOp("Sheet1", "A1", [["5"]])] },
    });
    const written = readFileSync(output);
    expect(result).toEqual({ output_path: output, bytes: written.length });
    const sheet = await (await JSZip.loadAsync(written)).file("xl/worksheets/sheet1.xml").async("string");
    expect(sheet).toMatch(/<c r="A1"[^>]*><v>5<\/v><\/c>/);
    expect(sheet).toContain("<v>10</v>");
  });
});
