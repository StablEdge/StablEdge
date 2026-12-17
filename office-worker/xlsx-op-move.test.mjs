import { describe, expect, it } from "vitest";
import { XLSX_OP_MOVE_RANGE } from "./xlsx-op-move.mjs";
import { lookupXlsxOp } from "./xlsx-op-registry.mjs";
import { buildFixtureBase64 } from "./xlsx-fixture.test-helper.mjs";
import { memoryParts } from "./xlsx-op-parts.test-helper.mjs";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";

const S1 = "xl/worksheets/sheet1.xml";
const S2 = "xl/worksheets/sheet2.xml";
const handler = lookupXlsxOp(XLSX_OP_MOVE_RANGE);
const move = (fields) => ({ kind: XLSX_OP_MOVE_RANGE, sheet_id: "1", ...fields });

async function setup(tail = "") {
  const memory = await memoryParts(await buildFixtureBase64());
  if (tail) memory.files.set(S1, memory.files.get(S1).replace("</sheetData>", `</sheetData>${tail}`));
  return memory;
}

describe("xlsx_move_range handler", () => {
  it("registers as a parts op that recalculates", () => {
    expect(handler).toMatchObject({ scope: "parts", recalcAfter: true });
  });

  it("moves cells on the same sheet and follows references across the workbook", async () => {
    const { parts, ctx, files } = await setup();
    expect(handler.apply(parts, move({ source: "A1:A3", dest_cell: "E5" }), ctx)).toEqual({
      layoutChanged: ["1"],
      sheetsChanged: false,
    });
    const xml = files.get(S1);
    expect(xml).not.toContain('r="A1"');
    expect(xml).toContain('<c r="E5" s="1"><v>10</v></c>');
    expect(xml).toContain("<f>SUM(E5:E7)</f>");
    expect(xml).toContain("<f>E6*2</f>");
    expect(files.get(S2)).toContain("<f>数据!A4</f>");
  });

  it("moves to another sheet, re-hosting formulas and carrying merges", async () => {
    const { parts, ctx, files } = await setup('<mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells><pageMargins left="0.7"/>');
    handler.apply(parts, move({ source: "A1:B4", dest_cell: "B2", dest_sheet_id: "汇总" }), ctx);
    const source = files.get(S1);
    const dest = files.get(S2);
    expect(source).not.toContain("<mergeCells");
    expect(source).toContain("<f>汇总!B2*2</f>");
    expect(dest).toContain('<mergeCell ref="B3:C3"/>');
    expect(dest).toContain("<f>SUM(B2:B4)</f>");
    expect(dest).toContain("<f>汇总!B5</f>");
  });

  it("turns references to overwritten cells into #REF!", async () => {
    const { parts, ctx, files } = await setup();
    handler.apply(parts, move({ source: "A9", dest_cell: "A4" }), ctx);
    expect(files.get(S1)).toContain('<c r="A4"><v>9</v></c>');
    expect(files.get(S2)).toContain("<f>数据!#REF!</f>");
  });

  it("relocates merges, conditional formatting and validation on the same sheet", async () => {
    const { parts, ctx, files } = await setup(
      '<mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells>' +
        '<conditionalFormatting sqref="A1:A3 H9"><cfRule type="expression" priority="1"><formula>A1&gt;10</formula></cfRule></conditionalFormatting>' +
        '<dataValidations count="1"><dataValidation type="whole" sqref="B1:B3"><formula1>0</formula1></dataValidation></dataValidations>',
    );
    handler.apply(parts, move({ source: "A1:B3", dest_cell: "F1" }), ctx);
    const xml = files.get(S1);
    expect(xml).toContain('<mergeCell ref="F2:G2"/>');
    expect(xml).toContain('sqref="H9 F1:F3"');
    expect(xml).toContain("<formula>F1&gt;10</formula>");
    expect(xml).toContain('sqref="G1:G3"');
  });

  it("rejects before writing anything", async () => {
    const cases = [
      ['<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>', move({ source: "A1", dest_cell: "F1" }), OFFICE_WORKER_ERROR.OP_INVALID],
      [
        '<conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>TRUE</formula></cfRule></conditionalFormatting>',
        move({ source: "A1:B3", dest_cell: "B2", dest_sheet_id: "2" }),
        OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
      ],
    ];
    for (const [tail, op, code] of cases) {
      const { parts, ctx, writes } = await setup(tail);
      expect(() => handler.apply(parts, op, ctx)).toThrow(expect.objectContaining({ code }));
      expect(writes).toEqual([]);
    }
  });

  it("does nothing when moving onto itself", async () => {
    const { parts, ctx, writes } = await setup();
    expect(handler.apply(parts, move({ source: "A1:A3", dest_cell: "A1" }), ctx)).toEqual({ layoutChanged: [], sheetsChanged: false });
    expect(writes).toEqual([]);
  });
});
