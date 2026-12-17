import { beforeAll, describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { applyXlsxChangeSet } from "./xlsx.mjs";
import { buildFixtureBase64, changeSet, inspectCells, partText } from "./xlsx-fixture.test-helper.mjs";

let fixture;
beforeAll(async () => {
  fixture = await buildFixtureBase64();
});

async function apply(ops) {
  return (await applyXlsxChangeSet({ xlsx_base64: fixture, change_set: changeSet(ops) })).xlsx_base64;
}

async function expectCode(ops, code) {
  const error = await apply(ops).catch((e) => e);
  expect(error).toBeInstanceOf(OfficeWorkerError);
  expect(error.code).toBe(code);
  return error;
}

describe("xlsx_set_cell_value / xlsx_set_cell_formula 命中", () => {
  it("改值后保留样式，依赖公式缓存值随之刷新（同表与跨表）", async () => {
    const out = await apply([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A1", value: "100" }]);
    const cells = await inspectCells(out);
    expect(cells.get("数据").get("A1").value).toBe("100");
    expect(cells.get("数据").get("A1").style?.bold).toBe(true);
    expect(cells.get("数据").get("A4")).toMatchObject({ value: "150", formula: "SUM(A1:A3)" });
    expect(cells.get("汇总").get("A1")).toMatchObject({ value: "150", formula: "数据!A4" });
  });

  it("按工作表名定位，新建格与新建行按序插入，文本写成内联字符串", async () => {
    const out = await apply([
      { kind: "xlsx_set_cell_value", sheet_id: "数据", cell: "b2", value: "备注 <x>" },
      { kind: "xlsx_set_cell_value", sheet_id: "数据", cell: "A6", value: "7" },
    ]);
    const xml = await partText(out, "xl/worksheets/sheet1.xml");
    expect(xml.indexOf('<row r="6">')).toBeGreaterThan(xml.indexOf('<row r="4">'));
    expect(xml.indexOf('<row r="6">')).toBeLessThan(xml.indexOf('<row r="9">'));
    expect(xml).toMatch(/<c r="A2"><v>20<\/v><\/c><c r="B2" t="inlineStr">/);
    const cells = await inspectCells(out);
    expect(cells.get("数据").get("B2").value).toBe("备注 <x>");
    expect(cells.get("数据").get("A6").value).toBe("7");
  });

  it("写公式：带或不带 = 都存为公式并算出缓存值，value 以 = 开头同样按公式写", async () => {
    const out = await apply([
      { kind: "xlsx_set_cell_formula", sheet_id: "1", cell: "E1", formula: "=A1+A2" },
      { kind: "xlsx_set_cell_formula", sheet_id: "1", cell: "E2", formula: 'IF(A3>25,"大","小")' },
      { kind: "xlsx_set_cell_value", sheet_id: "1", cell: "E3", value: "=AVERAGE(A1:A3)" },
    ]);
    const xml = await partText(out, "xl/worksheets/sheet1.xml");
    expect(xml).toContain('<c r="E1"><f>A1+A2</f><v>30</v></c>');
    expect(xml).toContain('<c r="E2" t="str"><f>IF(A3&gt;25,"大","小")</f><v>大</v></c>');
    const cells = await inspectCells(out);
    expect(cells.get("数据").get("E3")).toMatchObject({ formula: "AVERAGE(A1:A3)", value: "20" });
  });

  it("清空值保留带样式的空格", async () => {
    const out = await apply([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A1", value: "" }]);
    expect(await partText(out, "xl/worksheets/sheet1.xml")).toContain('<c r="A1" s="1"/>');
  });
});

describe("公式保留", () => {
  it("改普通值不动其它公式文本；引擎不支持的近似函数保留原缓存值", async () => {
    const out = await apply([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A2", value: "21" }]);
    const xml = await partText(out, "xl/worksheets/sheet1.xml");
    expect(xml).toContain('<c r="D1"><f>TODAY()</f><v>45000</v></c>');
    expect(xml).toContain('<f t="shared" ref="C1:C3" si="0">A1*2</f>');
    expect(xml).toContain('<c r="C2"><f t="shared" si="0"/>');
  });

  it("覆盖共享公式主格时，从属格展开为显式公式而不是丢失", async () => {
    const out = await apply([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "C1", value: "5" }]);
    const cells = await inspectCells(out);
    expect(cells.get("数据").get("C1")).toMatchObject({ value: "5", formula: null });
    expect(cells.get("数据").get("C2").formula).toBe("A2*2");
    expect(cells.get("数据").get("C3").formula).toBe("A3*2");
  });

  it("写入后要求 Excel 打开时全量重算，并移除过期的 calcChain", async () => {
    const out = await apply([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A3", value: "1" }]);
    expect(await partText(out, "xl/workbook.xml")).toContain('<calcPr fullCalcOnLoad="1" calcId="191029"/>');
    expect(await partText(out, "xl/calcChain.xml")).toBeNull();
    expect(await partText(out, "xl/_rels/workbook.xml.rels")).not.toContain("calcChain");
    expect(await partText(out, "[Content_Types].xml")).not.toContain("calcChain");
  });
});

describe("未命中如实报错（整批不产出）", () => {
  it("工作表不存在", async () => {
    const error = await expectCode(
      [
        { kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A1", value: "1" },
        { kind: "xlsx_set_cell_value", sheet_id: "9", cell: "A1", value: "1" },
      ],
      OFFICE_WORKER_ERROR.SHEET_NOT_FOUND,
    );
    expect(error.message).toMatch(/^ops\[1\]: sheet not found: 9/);
  });

  it("单元格地址不合法", async () => {
    for (const cell of ["", "1A", "A0", "XFE1", "A1048577", "A1:B2"]) {
      await expectCode([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell, value: "1" }], OFFICE_WORKER_ERROR.CELL_REF_INVALID);
    }
  });

  it("未知 op、缺字段、空公式", async () => {
    await expectCode([{ kind: "xlsx_merge_cells", sheet_id: "1" }], OFFICE_WORKER_ERROR.OP_UNSUPPORTED);
    await expectCode([{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A1" }], OFFICE_WORKER_ERROR.OP_INVALID);
    await expectCode([{ kind: "xlsx_set_cell_formula", sheet_id: "1", cell: "A1", formula: " = " }], OFFICE_WORKER_ERROR.OP_INVALID);
  });
});
