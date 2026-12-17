/**
 * 批 3 表格工具 op：按批 2 注册表的处理器形状直接调 apply(parts, op, ctx)，部件用内存版 XlsxParts
 * （xlsx-op-parts.test-helper.mjs），夹具见 xlsx-fixture.test-helper.mjs。
 */

import { beforeAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { buildFixtureBase64, inspectCells, partText } from "./xlsx-fixture.test-helper.mjs";
import { memoryParts, partsToBase64 } from "./xlsx-op-parts.test-helper.mjs";
import { XLSX_TOOL_HANDLERS, XLSX_TOOL_OP } from "./xlsx-op-tools.mjs";

const SHEET1 = "xl/worksheets/sheet1.xml";

let fixture;
beforeAll(async () => {
  fixture = await buildFixtureBase64();
});

async function run(ops, base = fixture) {
  const { parts, ctx, files, writes } = await memoryParts(base);
  const results = ops.map((op) => XLSX_TOOL_HANDLERS[op.kind].apply(parts, op, ctx));
  return { out: await partsToBase64(files), results, writes };
}

async function apply(ops, base = fixture) {
  return (await run(ops, base)).out;
}

/** 失败的 op 不写任何部件。 */
async function expectCode(ops, code) {
  const { parts, ctx, writes } = await memoryParts(fixture);
  let error = null;
  try {
    for (const op of ops) XLSX_TOOL_HANDLERS[op.kind].apply(parts, op, ctx);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(OfficeWorkerError);
  expect(error.code).toBe(code);
  expect(writes).toEqual([]);
}

describe("处理器登记形状", () => {
  it("12 个 kind 都是 scope=parts，返回布局 / 表清单变化", async () => {
    expect(Object.keys(XLSX_TOOL_HANDLERS).sort()).toEqual(Object.values(XLSX_TOOL_OP).sort());
    for (const handler of Object.values(XLSX_TOOL_HANDLERS)) expect(handler.scope).toBe("parts");
    const { results } = await run([
      { kind: "xlsx_insert_rows", sheet_id: "数据", start_row: 2, count: 1 },
      { kind: "xlsx_rename_sheet", sheet_id: "2", new_name: "总表" },
      { kind: "xlsx_set_range_style", sheet_id: "1", range: "A1", style: { italic: true } },
      { kind: "xlsx_set_freeze", sheet_id: "1", rows: 1, cols: 0 },
    ]);
    expect(results).toEqual([
      { layoutChanged: ["1"], sheetsChanged: false },
      { layoutChanged: [], sheetsChanged: true },
      { layoutChanged: [], sheetsChanged: false },
      { layoutChanged: ["1"], sheetsChanged: false },
    ]);
  });

  it("只有会改公式值的 op 声明 recalcAfter", () => {
    const recalc = Object.values(XLSX_TOOL_HANDLERS)
      .filter((handler) => handler.recalcAfter === true)
      .map((handler) => handler.kind)
      .sort();
    expect(recalc).toEqual(["xlsx_delete_cols", "xlsx_delete_rows", "xlsx_replace_text", "xlsx_sort_range"]);
    for (const handler of Object.values(XLSX_TOOL_HANDLERS)) expect(typeof handler.recalcAfter).toBe("boolean");
  });
});

describe("插删行", () => {
  it("插入行：下方单元格、同表与跨表公式、共享公式一起后移", async () => {
    const out = await apply([{ kind: "xlsx_insert_rows", sheet_id: "1", start_row: 2, count: 2 }]);
    const cells = await inspectCells(out);
    const data = cells.get("数据");
    expect(data.get("A1").value).toBe("10");
    expect(data.has("A2")).toBe(false);
    expect(data.get("A4").value).toBe("20");
    expect(data.get("A6")).toMatchObject({ formula: "SUM(A1:A5)", value: "60" });
    expect(data.get("C4").formula).toBe("A4*2");
    expect(data.get("A11").value).toBe("9");
    expect(cells.get("汇总").get("A1").formula).toBe("数据!A6");
  });

  it("删除行：区间收缩，被删的单格引用变 #REF!", async () => {
    const out = await apply([{ kind: "xlsx_delete_rows", sheet_id: "数据", start_row: 2, count: 1 }]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("A2").value).toBe("30");
    expect(data.get("A3")).toMatchObject({ formula: "SUM(A1:A2)", value: "40" });
    expect(data.get("C2").formula).toBe("A2*2");
    const removed = await apply([{ kind: "xlsx_delete_rows", sheet_id: "1", start_row: 4, count: 1 }]);
    expect((await inspectCells(removed)).get("汇总").get("A1").formula).toBe("数据!#REF!");
  });

  it("参数不合法时整批失败", async () => {
    await expectCode([{ kind: "xlsx_insert_rows", sheet_id: "1", start_row: 0, count: 1 }], OFFICE_WORKER_ERROR.OP_INVALID);
    await expectCode([{ kind: "xlsx_delete_rows", sheet_id: "1", start_row: 2, count: 0 }], OFFICE_WORKER_ERROR.OP_INVALID);
    await expectCode([{ kind: "xlsx_insert_rows", sheet_id: "9", start_row: 2, count: 1 }], OFFICE_WORKER_ERROR.SHEET_NOT_FOUND);
  });
});

describe("插删列", () => {
  it("在 B 列前插一列：B 以后右移，A 列引用不动", async () => {
    const out = await apply([{ kind: "xlsx_insert_cols", sheet_id: "1", start_col: "B", count: 1 }]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("C1").value).toBe("名称");
    expect(data.get("D1").formula).toBe("A1*2");
    expect(data.get("D3").formula).toBe("A3*2");
    expect(data.get("A4").formula).toBe("SUM(A1:A3)");
  });

  it("删除 A 列：引用 A 列的公式变 #REF!", async () => {
    const out = await apply([{ kind: "xlsx_delete_cols", sheet_id: "1", start_col: "A", count: 1 }]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("A1").value).toBe("名称");
    expect(data.get("B1").formula).toBe("#REF!*2");
    await expectCode([{ kind: "xlsx_delete_cols", sheet_id: "1", start_col: "1", count: 1 }], OFFICE_WORKER_ERROR.CELL_REF_INVALID);
  });
});

describe("xlsx_rename_sheet", () => {
  it("改名后其它表公式与定义名称里的前缀一起改，需要时加引号", async () => {
    const out = await apply([
      { kind: "xlsx_rename_sheet", sheet_id: "1", new_name: "销售 数据" },
      { kind: "xlsx_rename_sheet", sheet_id: "汇总", new_name: "总表" },
    ]);
    expect((await inspectCells(out)).get("总表").get("A1").formula).toBe("'销售 数据'!A4");
    const workbook = await partText(out, "xl/workbook.xml");
    expect(workbook).toContain('name="销售 数据"');
    expect(workbook).toContain(">总表!$A$1</definedName>");
  });

  it("重名（不分大小写）或非法名拒绝", async () => {
    await expectCode([{ kind: "xlsx_rename_sheet", sheet_id: "1", new_name: "汇总" }], OFFICE_WORKER_ERROR.SHEET_NAME_INVALID);
    await expectCode([{ kind: "xlsx_rename_sheet", sheet_id: "1", new_name: "a/b" }], OFFICE_WORKER_ERROR.SHEET_NAME_INVALID);
  });
});

describe("样式与粘贴格式", () => {
  it("补丁只改给了的字段，同样的结果复用同一个 xf", async () => {
    const out = await apply([
      { kind: "xlsx_set_range_style", sheet_id: "1", range: "A2:A3", style: { bold: true, fill_color: "#FF0000" } },
    ]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("A2").style).toMatchObject({ bold: true, backgroundColor: "#FF0000" });
    const xml = await partText(out, SHEET1);
    const s2 = xml.match(/<c r="A2" s="(\d+)"/)?.[1];
    expect(s2).toBeDefined();
    expect(xml).toContain(`<c r="A3" s="${s2}"`);
    expect(await partText(out, "xl/styles.xml")).toMatch(/<cellXfs count="3">/);
  });

  it("外框只加在区域四周，空格补成带样式的空格", async () => {
    const out = await apply([{ kind: "xlsx_set_range_style", sheet_id: "1", range: "E1:F2", style: { border: "outside" } }]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("E1").style.border).toMatchObject({ top: { style: "thin" }, left: { style: "thin" }, right: null });
    expect(data.get("F2").style.border).toMatchObject({ bottom: { style: "thin" }, right: { style: "thin" }, top: null });
  });

  it("数字格式与字体：自定义格式追加 numFmt，带 id 164", async () => {
    const out = await apply([
      { kind: "xlsx_set_range_style", sheet_id: "1", range: "A1", style: { num_fmt: "0.000", font_name: "Arial", font_size_pt: 14 } },
    ]);
    const styles = await partText(out, "xl/styles.xml");
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="0.000"/>');
    expect((await inspectCells(out)).get("数据").get("A1").style).toMatchObject({ bold: true, fontFamily: "Arial", fontSize: 14 });
  });

  it("格式刷：源样式平铺到目标区域", async () => {
    const out = await apply([{ kind: "xlsx_copy_range_style", sheet_id: "1", source_range: "A1", target_range: "A2:B3" }]);
    const xml = await partText(out, SHEET1);
    for (const ref of ["A2", "A3", "B2", "B3"]) expect(xml).toContain(`<c r="${ref}" s="1"`);
  });

  it("空补丁或非法颜色拒绝", async () => {
    await expectCode([{ kind: "xlsx_set_range_style", sheet_id: "1", range: "A1", style: {} }], OFFICE_WORKER_ERROR.OP_INVALID);
    await expectCode(
      [{ kind: "xlsx_set_range_style", sheet_id: "1", range: "A1", style: { font_color: "red" } }],
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
  });
});

describe("xlsx_sort_range", () => {
  it("降序整格搬动，样式跟着走，区域外公式不动", async () => {
    const out = await apply([{ kind: "xlsx_sort_range", sheet_id: "1", range: "A1:A3", keys: [{ col: "A", descending: true }] }]);
    const data = (await inspectCells(out)).get("数据");
    expect(["A1", "A2", "A3"].map((ref) => data.get(ref).value)).toEqual(["30", "20", "10"]);
    expect(data.get("A3").style?.bold).toBe(true);
    expect(data.get("A4")).toMatchObject({ formula: "SUM(A1:A3)", value: "60" });
  });

  it("has_header 保留首行；键列不在区域里拒绝", async () => {
    const out = await apply([
      { kind: "xlsx_sort_range", sheet_id: "1", range: "A1:A3", has_header: true, keys: [{ col: "A", descending: true }] },
    ]);
    const data = (await inspectCells(out)).get("数据");
    expect(["A1", "A2", "A3"].map((ref) => data.get(ref).value)).toEqual(["10", "30", "20"]);
    await expectCode(
      [{ kind: "xlsx_sort_range", sheet_id: "1", range: "A1:A3", keys: [{ col: "C" }] }],
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
  });
});

describe("冻结、列宽、行高", () => {
  it("冻结首行首列，再取消", async () => {
    const frozen = await apply([{ kind: "xlsx_set_freeze", sheet_id: "1", rows: 1, cols: 1 }]);
    const xml = await partText(frozen, SHEET1);
    expect(xml).toContain('<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>');
    expect(xml.indexOf("<sheetViews>")).toBeLessThan(xml.indexOf("<sheetData"));
    const thawed = await apply([{ kind: "xlsx_set_freeze", sheet_id: "1", rows: 0, cols: 0 }], frozen);
    expect(await partText(thawed, SHEET1)).not.toContain("<pane");
  });

  it("列宽写进 cols 并合并相邻列；行高写在 row 上", async () => {
    const out = await apply([
      { kind: "xlsx_set_col_width", sheet_id: "1", start_col: "B", end_col: "C", width: 20 },
      { kind: "xlsx_set_row_height", sheet_id: "1", start_row: 2, end_row: 3, height_pt: 30 },
      { kind: "xlsx_set_row_height", sheet_id: "1", start_row: 5, end_row: 5, hidden: true },
    ]);
    const xml = await partText(out, SHEET1);
    expect(xml).toContain('<cols><col min="2" max="3" width="20" customWidth="1"/></cols><sheetData>');
    expect(xml).toMatch(/<row(?=[^>]*\br="2")(?=[^>]*\bht="30")(?=[^>]*\bcustomHeight="1")[^>]*>/);
    expect(xml).toMatch(/<row(?=[^>]*\br="5")(?=[^>]*\bhidden="1")[^>]*\/>/);
    await expectCode([{ kind: "xlsx_set_col_width", sheet_id: "1", start_col: "B", end_col: "C" }], OFFICE_WORKER_ERROR.OP_INVALID);
  });
});

describe("xlsx_replace_text", () => {
  it("只改常量格，公式格不动；不分大小写与整格匹配", async () => {
    const out = await apply([{ kind: "xlsx_replace_text", find: "名称", replace: "Name" }]);
    const data = (await inspectCells(out)).get("数据");
    expect(data.get("B1").value).toBe("Name");
    const formulas = await apply([{ kind: "xlsx_replace_text", sheet_id: "1", find: "A1", replace: "B1" }]);
    expect((await inspectCells(formulas)).get("数据").get("C1").formula).toBe("A1*2");
    const whole = await apply([{ kind: "xlsx_replace_text", sheet_id: "1", find: "NAME", replace: "x", whole_cell: true }], out);
    expect((await inspectCells(whole)).get("数据").get("B1").value).toBe("x");
    const cased = await apply([{ kind: "xlsx_replace_text", find: "NAME", replace: "y", match_case: true }], out);
    expect((await inspectCells(cased)).get("数据").get("B1").value).toBe("Name");
    await expectCode([{ kind: "xlsx_replace_text", find: "", replace: "x" }], OFFICE_WORKER_ERROR.OP_INVALID);
  });
});
