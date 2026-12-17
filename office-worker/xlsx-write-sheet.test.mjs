import { beforeAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import { applyXlsxChangeSet } from "./xlsx.mjs";
import { buildFixtureBase64, changeSet, inspectCells, partText } from "./xlsx-fixture.test-helper.mjs";

let fixture;
beforeAll(async () => {
  fixture = await buildFixtureBase64();
});

async function apply(ops, base = fixture) {
  return (await applyXlsxChangeSet({ xlsx_base64: base, change_set: changeSet(ops) })).xlsx_base64;
}

async function codeOf(ops, base = fixture) {
  return (await apply(ops, base).catch((e) => e)).code;
}

describe("xlsx_add_sheet", () => {
  it("追加工作表并同步 workbook / rels / Content_Types，同批可按名写入并引用", async () => {
    const out = await apply([
      { kind: "xlsx_add_sheet", name: "新表&1" },
      { kind: "xlsx_set_cell_value", sheet_id: "新表&1", cell: "A1", value: "5" },
      { kind: "xlsx_set_cell_formula", sheet_id: "新表&1", cell: "B1", formula: "A1+数据!A1" },
    ]);
    expect(await partText(out, "xl/workbook.xml")).toContain('<sheet name="新表&amp;1" sheetId="3" r:id="rId5"/>');
    expect(await partText(out, "xl/_rels/workbook.xml.rels")).toContain('Id="rId5"');
    expect(await partText(out, "xl/_rels/workbook.xml.rels")).toContain('Target="worksheets/sheet3.xml"');
    expect(await partText(out, "[Content_Types].xml")).toContain('PartName="/xl/worksheets/sheet3.xml"');
    const cells = await inspectCells(out);
    expect([...cells.keys()]).toEqual(["数据", "汇总", "新表&1"]);
    expect(cells.get("新表&1").get("B1")).toMatchObject({ formula: "A1+数据!A1", value: "15" });
  });

  it("非法名或重名（不区分大小写）报 OFFICE_SHEET_NAME_INVALID", async () => {
    for (const name of ["", "a/b", "x".repeat(32), "'q", "数据"]) {
      expect(await codeOf([{ kind: "xlsx_add_sheet", name }])).toBe(OFFICE_WORKER_ERROR.SHEET_NAME_INVALID);
    }
    const added = await apply([{ kind: "xlsx_add_sheet", name: "Report" }]);
    expect(await codeOf([{ kind: "xlsx_add_sheet", name: "REPORT" }], added)).toBe(OFFICE_WORKER_ERROR.SHEET_NAME_INVALID);
  });
});

describe("xlsx_delete_sheet", () => {
  it("删除工作表并清理部件、关系、局部名和越界的 activeTab", async () => {
    const out = await apply([{ kind: "xlsx_delete_sheet", sheet_id: "汇总" }]);
    const workbook = await partText(out, "xl/workbook.xml");
    expect(workbook).not.toContain("汇总");
    expect(workbook).not.toContain("definedName");
    expect(workbook).toContain('activeTab="0"');
    expect(await partText(out, "xl/worksheets/sheet2.xml")).toBeNull();
    expect(await partText(out, "xl/_rels/workbook.xml.rels")).not.toContain('Id="rId2"');
    expect(await partText(out, "[Content_Types].xml")).not.toContain("sheet2.xml");
    const cells = await inspectCells(out);
    expect([...cells.keys()]).toEqual(["数据"]);
    expect(cells.get("数据").get("A4").formula).toBe("SUM(A1:A3)");
  });

  it("删除排前的表时，后续表的 localSheetId 前移", async () => {
    const out = await apply([{ kind: "xlsx_delete_sheet", sheet_id: "1" }]);
    expect(await partText(out, "xl/workbook.xml")).toContain('<definedName name="Total" localSheetId="0">');
  });

  it("未命中与删最后一张都如实报错", async () => {
    expect(await codeOf([{ kind: "xlsx_delete_sheet", sheet_id: "不存在" }])).toBe(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND);
    expect(
      await codeOf([
        { kind: "xlsx_delete_sheet", sheet_id: "2" },
        { kind: "xlsx_delete_sheet", sheet_id: "1" },
      ]),
    ).toBe(OFFICE_WORKER_ERROR.SHEET_DELETE_LAST);
  });

  it("删除后再写被删的表报 OFFICE_SHEET_NOT_FOUND", async () => {
    expect(
      await codeOf([
        { kind: "xlsx_delete_sheet", sheet_id: "2" },
        { kind: "xlsx_set_cell_value", sheet_id: "2", cell: "A1", value: "1" },
      ]),
    ).toBe(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND);
  });
});
