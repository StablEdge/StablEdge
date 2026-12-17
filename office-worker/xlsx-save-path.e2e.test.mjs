/**
 * 按路径保存端到端（0.4.5 Agent 12 个 op 补齐的验收用例）：和 worker.mjs 一样 import xlsx-draft-register.mjs，
 * 不打桩，走真实的 zip-read / 会话 / 草稿 / zip-write。Agent 保存只走这一支（data_url 恒为 None）。
 *
 * 夹具见 xlsx-fixture.test-helper.mjs：数据 A1..A3 = 10/20/30，A4 = SUM(A1:A3)，C1..C3 共享公式 A1*2，A9 = 9；
 * 汇总 A1 = 数据!A4。
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import "./xlsx-draft-register.mjs";
import { buildFixtureBase64 } from "./xlsx-fixture.test-helper.mjs";
import { inspectXlsx } from "./xlsx.mjs";
import { hasPathSaveDeps } from "./xlsx-save-path.mjs";
import { XLSX_OP, applyXlsxChangeSet } from "./xlsx-write.mjs";
import { openZip } from "./zip-read.mjs";

const dir = mkdtempSync(join(tmpdir(), "xlsx-save-path-e2e-"));
mkdirSync(join(dir, "save"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let fixture;
beforeAll(async () => {
  fixture = Buffer.from(await buildFixtureBase64(), "base64");
});

let seq = 0;
/** 写一份输入文件，按路径保存到 tmpDir/save/ 下（和宿主 SaveOutput 的布局一致），返回结果和重新打开后的格子。 */
async function saveByPath(ops) {
  seq += 1;
  const input = join(dir, `in-${seq}.xlsx`);
  const output = join(dir, "save", `out-${seq}.xlsx`);
  writeFileSync(input, fixture);
  const result = await applyXlsxChangeSet({ xlsx_path: input, output_path: output, change_set: { ops } });
  const written = readFileSync(output);
  const reader = openZip(output);
  const entries = [...reader.entries.keys()];
  const workbook = reader.read("xl/workbook.xml").toString("utf8");
  reader.close();
  const { sheets } = await inspectXlsx({ xlsx_base64: written.toString("base64") });
  const cells = new Map(sheets.map((sheet) => [sheet.name, new Map(sheet.cells.map((cell) => [cell.ref, cell]))]));
  return { result, entries, workbook, cells, inputAfter: readFileSync(input) };
}

const valueOf = (sheet, ref) => sheet.get(ref)?.value;

describe("按路径保存端到端", () => {
  it("注册文件 import 后按路径保存可用", () => {
    expect(hasPathSaveDeps()).toBe(true);
  });

  it("插一行、填新行、排一次序：保存后能重新打开，值和顺序都对，原文件不动", async () => {
    const { result, entries, workbook, cells, inputAfter } = await saveByPath([
      { kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 1 },
      { kind: XLSX_OP.SET_CELL_VALUE, sheet_id: "数据", cell: "A2", value: "25" },
      { kind: "xlsx_sort_range", sheet_id: "1", range: "A1:A4", keys: [{ col: "A", descending: true }] },
    ]);
    // 按路径保存才有 rewritten_parts；退回整份重写只回 { output_path, bytes }。
    expect(result.rewritten_parts).toContain("xl/worksheets/sheet1.xml");
    expect(entries).toContain("xl/worksheets/sheet2.xml");
    const data = cells.get("数据");
    expect(["A1", "A2", "A3", "A4"].map((ref) => valueOf(data, ref))).toEqual(["30", "25", "20", "10"]);
    // 排序声明了 recalcAfter（批 3 xlsx-op-tools.mjs）：保存后在输出上重算，缓存值是新值不是旧的 60。
    expect(data.get("A5")).toMatchObject({ formula: "SUM(A1:A4)", value: "85" });
    expect(data.has("A9")).toBe(false);
    expect(valueOf(data, "A10")).toBe("9");
    expect(cells.get("汇总").get("A1")).toMatchObject({ formula: "数据!A5", value: "85" });
    // 有结构类 op：仍置 fullCalcOnLoad，Excel 打开时再算一遍（近似函数等引擎算不了的以 Excel 为准）。
    expect(workbook).toContain('fullCalcOnLoad="1"');
    expect(inputAfter.equals(fixture)).toBe(true);
  });

  it("只改值：经真实会话重算被波及的公式（同表、共享公式、跨表）", async () => {
    const { result, cells, inputAfter } = await saveByPath([
      { kind: XLSX_OP.SET_CELL_VALUE, sheet_id: "数据", cell: "A1", value: "100" },
    ]);
    expect(result.rewritten_parts).toContain("xl/worksheets/sheet1.xml");
    const data = cells.get("数据");
    expect(valueOf(data, "A1")).toBe("100");
    expect(data.get("A4")).toMatchObject({ formula: "SUM(A1:A3)", value: "150" });
    expect(valueOf(data, "C1")).toBe("200");
    expect(valueOf(data, "C2")).toBe("40");
    expect(cells.get("汇总").get("A1")).toMatchObject({ formula: "数据!A4", value: "150" });
    expect(inputAfter.equals(fixture)).toBe(true);
  });
});
