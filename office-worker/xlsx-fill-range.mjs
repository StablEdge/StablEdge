/**
 * xlsx_fill_range 的区间规划（纯函数）：校验源区 / 目标区的几何关系，按列（上下填）或按行（左右填）
 * 切成若干条线交给 xlsx-fill-series.mjs，再把结果换算回单元格地址。
 *
 * 只产出「要写哪些格」，不碰 XML：worker 的草稿覆盖层和保存写入都按同一份结果执行，
 * Agent 和人工共用一套规则。目标区比源区小（往回拖）不在这里处理，前端按清空选区发。
 */

import { FILL_MODE, extendFillLine } from "./xlsx-fill-series.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { shiftFormulaRefs } from "./xlsx-formula.mjs";
import { columnIndex } from "./xlsx-xml.mjs";

/** 一次填充最多写的格数，和复制上限一致；超出明确报错，不截断。 */
export const FILL_MAX_CELLS = 2_000_000;

export const FILL_AXIS = Object.freeze({ ROWS: "rows", COLS: "cols" });

const RANGE_RE = /^\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/;

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

/**
 * "A1:C3" / "B2" → { top, left, bottom, right }。行号 1 起、列号 0 起（和 xlsx-xml 的 splitCellRef 同口径），
 * 地址不合法抛 OP_INVALID。
 */
export function parseFillRange(text) {
  const match = RANGE_RE.exec(String(text ?? "").trim().toUpperCase());
  if (!match) throw invalid(`xlsx_fill_range: bad range ${JSON.stringify(text)}`);
  const [, c1, r1, c2 = c1, r2 = r1] = match;
  const cols = [columnIndex(c1), columnIndex(c2)];
  const rows = [Number(r1), Number(r2)];
  return {
    top: Math.min(...rows),
    left: Math.min(...cols),
    bottom: Math.max(...rows),
    right: Math.max(...cols),
  };
}

/**
 * 目标区必须包含源区，并且只往一个方向延伸（照 Excel：不能同时往下和往右）。
 * 返回 { axis, backward, count }；目标区等于源区时 count 为 0。
 */
export function fillDirection(source, target) {
  const contains =
    target.top <= source.top &&
    target.left <= source.left &&
    target.bottom >= source.bottom &&
    target.right >= source.right;
  if (!contains) throw invalid("xlsx_fill_range: target must contain source");
  const up = source.top - target.top;
  const down = target.bottom - source.bottom;
  const left = source.left - target.left;
  const right = target.right - source.right;
  const extended = [up, down, left, right].filter((n) => n > 0).length;
  if (extended > 1) throw invalid("xlsx_fill_range: target must extend in one direction only");
  if (up || down) return { axis: FILL_AXIS.ROWS, backward: up > 0, count: up || down };
  return { axis: FILL_AXIS.COLS, backward: left > 0, count: left || right };
}

/**
 * params：
 * - source / target：区间文本（如 "A1:A3" / "A1:A20"）。
 * - readCell(row, col)（行 1 起、列 0 起）：返回 `{ type, value, formula? }`（见 FILL_CELL_TYPE），日期由调用方按数字格式判。
 * - translateFormula(formula, dRow, dCol)：平移相对引用，Excel 语义（$ 锁定不动）；缺省用
 *   shiftFormulaRefs，批 3 的通用引用改写到位后由调用方传入。
 * - mode / date1904：见 extendFillLine。
 *
 * 返回 `[{ row, col, type, value, formula?, styleFrom: { row, col } }]`，按线、再按离源区由近到远排。
 */
export function planFillRange(params) {
  const source = parseFillRange(params.source);
  const target = parseFillRange(params.target);
  const { axis, backward, count } = fillDirection(source, target);
  if (count === 0) return [];
  const byRows = axis === FILL_AXIS.ROWS;
  const lineCount = byRows ? source.right - source.left + 1 : source.bottom - source.top + 1;
  if (lineCount * count > FILL_MAX_CELLS) {
    throw invalid(`xlsx_fill_range: more than ${FILL_MAX_CELLS} cells`);
  }
  const lineLength = byRows ? source.bottom - source.top + 1 : source.right - source.left + 1;
  const start = byRows ? source.top : source.left;
  const edge = backward ? start : start + lineLength - 1;
  const options = { backward, mode: params.mode ?? FILL_MODE.AUTO, date1904: params.date1904 };
  const translate = params.translateFormula ?? shiftFormulaRefs;
  const writes = [];
  for (let line = 0; line < lineCount; line += 1) {
    const fixed = (byRows ? source.left : source.top) + line;
    const at = (along) => (byRows ? { row: along, col: fixed } : { row: fixed, col: along });
    const cells = [];
    for (let i = 0; i < lineLength; i += 1) {
      const { row, col } = at(start + i);
      cells.push(params.readCell(row, col));
    }
    extendFillLine(cells, count, options).forEach((item, j) => {
      const position = backward ? edge - 1 - j : edge + 1 + j;
      const { row, col } = at(position);
      const write = { row, col, type: item.type, value: item.value, styleFrom: at(start + item.sourceIndex) };
      if (item.formula !== undefined) {
        write.formula = byRows
          ? translate(item.formula, item.offset, 0)
          : translate(item.formula, 0, item.offset);
      }
      writes.push(write);
    });
  }
  return writes;
}
