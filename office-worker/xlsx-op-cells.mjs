/**
 * 改值的三个 op（scope=cells）：xlsx_set_cell_value、xlsx_set_cell_formula、xlsx_set_range_values。
 * 返回 0 基区间和逐格的解析结果；值怎么写进 XML 由调用方（草稿 / 按行保存）决定。
 */

import { XLSX_OP } from "./xlsx-op-names.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import {
  checkRangeValues,
  parseCellInput,
  parseFormulaInput,
  parseLegacyInput,
  parseRange,
} from "./xlsx-range-input.mjs";
import { normalizeCellRef } from "./xlsx-write-cell.mjs";

/** parseRange 的 1 基行区间 → 0 基 XlsxRange。 */
function zeroBased(range) {
  return { r0: range.minRow - 1, c0: range.minCol, r1: range.maxRow - 1, c1: range.maxCol };
}

function singleCell(op, ctx, input) {
  const ref = normalizeCellRef(requireOpField(op, "cell"));
  const sheetId = ctx.resolveSheetId(requireOpField(op, "sheet_id"));
  return { sheetId, range: { r0: ref.row - 1, c0: ref.col, r1: ref.row - 1, c1: ref.col }, inputAt: () => input };
}

registerXlsxOp({
  kind: XLSX_OP.SET_CELL_VALUE,
  scope: XLSX_OP_SCOPE.CELLS,
  cells: (op, ctx) => singleCell(op, ctx, parseLegacyInput(String(requireOpField(op, "value")))),
});

registerXlsxOp({
  kind: XLSX_OP.SET_CELL_FORMULA,
  scope: XLSX_OP_SCOPE.CELLS,
  cells: (op, ctx) => singleCell(op, ctx, parseFormulaInput(requireOpField(op, "formula"))),
});

registerXlsxOp({
  kind: XLSX_OP.SET_RANGE_VALUES,
  scope: XLSX_OP_SCOPE.CELLS,
  cells(op, ctx) {
    const range = parseRange(requireOpField(op, "range"));
    const values = requireOpField(op, "values");
    const { fill } = checkRangeValues(range, values);
    const sheetId = ctx.resolveSheetId(requireOpField(op, "sheet_id"));
    if (fill) {
      const input = parseCellInput(values[0][0]);
      return { sheetId, range: zeroBased(range), inputAt: () => input };
    }
    return { sheetId, range: zeroBased(range), inputAt: (dr, dc) => parseCellInput(values[dr][dc]) };
  },
});
