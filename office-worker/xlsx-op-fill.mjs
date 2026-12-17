/**
 * xlsx_fill_range 的注册表处理器（批 4，scope=cells，附录 A.7）：填充柄和 Agent 共用。
 * 序列推断和区间规划用 xlsx-fill-range.mjs / xlsx-fill-series.mjs，本文件只做两头的换算：
 * - 读源格：调用方在 ctx 里给 readCell(sheetId, row0, col0)，返回块编码的格子（encodeCell 的形状，
 *   { s, t, v, n?, f? }）或 null，口径是「叠加草稿后看到的值」。
 * - 写目标格：按格给 CellInput（xlsx-range-input.mjs），值怎么写进 XML 由草稿 / 保存决定。
 * - 样式：plan 多给一个可选的 styleAt(dr, dc) -> 样式号（照着的那个源格的 s），调用方认它就照 Excel
 *   把源格样式带过去（日期拖下来仍显示成日期）；不认就保留目标格原样式，只填值和公式。
 * 往回拖（目标比源区小）不走这里，前端按清空发 xlsx_set_range_values。
 */

import { FILL_CELL_TYPE, FILL_MODE } from "./xlsx-fill-series.mjs";
import { planFillRange } from "./xlsx-fill-range.mjs";
import { XLSX_OP_SCOPE, registerXlsxOp, requireOpField } from "./xlsx-op-registry.mjs";
import { INPUT_KIND, parseFormulaInput } from "./xlsx-range-input.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export const XLSX_OP_FILL_RANGE = "xlsx_fill_range";

const FILL_MODES = new Set(Object.values(FILL_MODE));
/** op.content：all = 值和样式（缺省），values_only = 只填值。formats_only 要结构类 op，这里不接。 */
const FILL_CONTENT = Object.freeze({ ALL: "all", VALUES_ONLY: "values_only" });
const FILL_CONTENTS = new Set(Object.values(FILL_CONTENT));
const EMPTY_FILL_CELL = Object.freeze({ type: FILL_CELL_TYPE.EMPTY, value: null });
const EMPTY_INPUT = Object.freeze({ kind: INPUT_KIND.EMPTY });

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/** 块编码的格子 → 序列推断的源格 `{ type, value, formula? }`。 */
export function fillCellOf(cell) {
  if (!cell) return EMPTY_FILL_CELL;
  const number = typeof cell.n === "number" ? cell.n : null;
  if (cell.f) return { type: FILL_CELL_TYPE.FORMULA, value: number ?? cell.v ?? null, formula: cell.f };
  if (cell.v === "" || cell.v == null) return EMPTY_FILL_CELL;
  if (cell.t === "d" && number !== null) return { type: FILL_CELL_TYPE.DATE, value: number };
  if (cell.t === "n" && number !== null) return { type: FILL_CELL_TYPE.NUMBER, value: number };
  if (cell.t === "b") return { type: FILL_CELL_TYPE.BOOL, value: number === 1 };
  return { type: FILL_CELL_TYPE.TEXT, value: String(cell.v) };
}

/** 规划结果的一格 → CellInput。文本一律按文本存（「=x」「001」这类不重新解释）。 */
export function inputOfFill(write) {
  if (write.formula !== undefined) return parseFormulaInput(write.formula);
  switch (write.type) {
    case FILL_CELL_TYPE.NUMBER:
    case FILL_CELL_TYPE.DATE:
      return { kind: INPUT_KIND.NUMBER, text: String(write.value) };
    case FILL_CELL_TYPE.BOOL:
      return { kind: INPUT_KIND.BOOL, value: Boolean(write.value) };
    case FILL_CELL_TYPE.TEXT:
      return { kind: INPUT_KIND.TEXT, text: String(write.value ?? "") };
    default:
      return EMPTY_INPUT;
  }
}

/** writes（行 1 起、列 0 起）→ 0 基外接区间和逐格输入。填充只朝一个方向，外接区间就是新填的那块。 */
export function cellsOfWrites(sheetId, writes) {
  if (writes.length === 0) return null;
  let r0 = Infinity;
  let c0 = Infinity;
  let r1 = -Infinity;
  let c1 = -Infinity;
  const inputs = new Map();
  const styles = new Map();
  for (const write of writes) {
    const row = write.row - 1;
    r0 = Math.min(r0, row);
    r1 = Math.max(r1, row);
    c0 = Math.min(c0, write.col);
    c1 = Math.max(c1, write.col);
    inputs.set(`${row}:${write.col}`, inputOfFill(write));
    if (typeof write.style === "number") styles.set(`${row}:${write.col}`, write.style);
  }
  return {
    sheetId,
    range: { r0, c0, r1, c1 },
    inputAt: (dr, dc) => inputs.get(`${r0 + dr}:${c0 + dc}`) ?? EMPTY_INPUT,
    styleAt: (dr, dc) => styles.get(`${r0 + dr}:${c0 + dc}`) ?? null,
  };
}

function fillCells(op, ctx) {
  if (typeof ctx?.readCell !== "function") {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
      `${XLSX_OP_FILL_RANGE}: reading source cells is not available here`,
    );
  }
  const mode = op.mode ?? FILL_MODE.AUTO;
  if (!FILL_MODES.has(mode)) throw invalid(`${XLSX_OP_FILL_RANGE}: unknown mode ${JSON.stringify(mode)}`);
  const content = op.content ?? FILL_CONTENT.ALL;
  if (!FILL_CONTENTS.has(content)) {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.OP_UNSUPPORTED,
      `${XLSX_OP_FILL_RANGE}: content ${JSON.stringify(content)} is not supported`,
    );
  }
  const withStyle = content === FILL_CONTENT.ALL;
  const sheetId = ctx.resolveSheetId(requireOpField(op, "sheet_id"));
  const sourceStyles = new Map();
  const writes = planFillRange({
    source: requireOpField(op, "source"),
    target: requireOpField(op, "target"),
    mode,
    date1904: Boolean(ctx.date1904),
    readCell(row, col) {
      const cell = ctx.readCell(sheetId, row - 1, col);
      if (withStyle && typeof cell?.s === "number") sourceStyles.set(`${row}:${col}`, cell.s);
      return fillCellOf(cell);
    },
  });
  for (const write of writes) {
    const style = sourceStyles.get(`${write.styleFrom.row}:${write.styleFrom.col}`);
    if (style !== undefined) write.style = style;
  }
  const plan = cellsOfWrites(sheetId, writes);
  if (!plan) throw invalid(`${XLSX_OP_FILL_RANGE}: target equals source, nothing to fill`);
  return plan;
}

registerXlsxOp({ kind: XLSX_OP_FILL_RANGE, scope: XLSX_OP_SCOPE.CELLS, cells: fillCells });
