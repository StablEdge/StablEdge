import { describe, expect, it } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import "./xlsx-op-kinds.mjs";
import { XLSX_OP } from "./xlsx-op-names.mjs";
import { XLSX_OP_SCOPE, lookupXlsxOp, registerXlsxOp, requireXlsxOp } from "./xlsx-op-registry.mjs";
import { INPUT_KIND } from "./xlsx-range-input.mjs";

const ctx = { resolveSheetId: (ref) => `id:${ref}` };

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error.code ?? error.message;
  }
  return null;
}

describe("xlsx op 注册表", () => {
  it("改值的三个 op 已登记，给出 0 基区间", () => {
    const one = lookupXlsxOp(XLSX_OP.SET_CELL_VALUE).cells({ kind: XLSX_OP.SET_CELL_VALUE, sheet_id: "数据", cell: "B3", value: "7" }, ctx);
    expect(one.sheetId).toBe("id:数据");
    expect(one.range).toEqual({ r0: 2, c0: 1, r1: 2, c1: 1 });
    expect(one.inputAt(0, 0)).toEqual({ kind: INPUT_KIND.NUMBER, text: "7" });

    const op = { kind: XLSX_OP.SET_RANGE_VALUES, sheet_id: "1", range: "A1:B2", values: [["1", "x"], ["=a1", ""]] };
    const many = requireXlsxOp(op).cells(op, ctx);
    expect(many.range).toEqual({ r0: 0, c0: 0, r1: 1, c1: 1 });
    expect(many.inputAt(1, 0)).toEqual({ kind: INPUT_KIND.FORMULA, formula: "A1" });
    expect(many.inputAt(1, 1)).toEqual({ kind: INPUT_KIND.EMPTY });
  });

  it("没登记的 kind 抛 OFFICE_OP_UNSUPPORTED，缺字段抛 OFFICE_OP_INVALID", () => {
    expect(codeOf(() => requireXlsxOp({ kind: "xlsx_no_such_op" }))).toBe(OFFICE_WORKER_ERROR.OP_UNSUPPORTED);
    const handler = lookupXlsxOp(XLSX_OP.SET_CELL_FORMULA);
    expect(codeOf(() => handler.cells({ kind: XLSX_OP.SET_CELL_FORMULA, sheet_id: "1", cell: "A1" }, ctx))).toBe(
      OFFICE_WORKER_ERROR.OP_INVALID,
    );
  });

  it("重复登记、scope 和函数对不上都直接报错", () => {
    expect(codeOf(() => registerXlsxOp({ kind: XLSX_OP.SET_CELL_VALUE, scope: XLSX_OP_SCOPE.CELLS, cells() {} }))).toMatch(
      /registered twice/,
    );
    expect(codeOf(() => registerXlsxOp({ kind: "xlsx_test_parts", scope: XLSX_OP_SCOPE.PARTS, cells() {} }))).toMatch(
      /needs a matching/,
    );
    expect(lookupXlsxOp("xlsx_test_parts")).toBeNull();
  });
});
