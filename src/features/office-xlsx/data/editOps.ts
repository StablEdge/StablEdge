/**
 * 批 2 编辑链路共用的 op 类型与区间换算（附录 A.0 / A.7）。
 * - 用户动作产出的正向 op 都是 OfficeOp 的 xlsx_* 变体，能进 ChangeSet 保存；
 * - worker edit 返回的反向 op 还可能是只在会话里用的 xlsx_session_restore（结构类 op 的快照回滚），
 *   不能进 ChangeSet。
 * 行列 0 基、闭区间；A1 地址只出现在 op 字段里。
 */
import type {
  OfficeOp,
  XlsxEditOp as GeneratedXlsxEditOp,
  XlsxSessionRestoreOp as GeneratedXlsxSessionRestoreOp,
} from "../../../generated/commands";
import { cellRef, parseCellRef } from "../model/xlsxModel";

export const XLSX_OP_SET_CELL_VALUE = "xlsx_set_cell_value";
export const XLSX_OP_SET_CELL_FORMULA = "xlsx_set_cell_formula";
export const XLSX_OP_SET_RANGE_VALUES = "xlsx_set_range_values";
export const XLSX_OP_SESSION_RESTORE = "xlsx_session_restore";

/** worker 一次 set_range_values 最多写的格数（同 office-worker/xlsx-range-input.mjs::MAX_RANGE_INPUT_CELLS）。 */
export const XLSX_MAX_RANGE_INPUT_CELLS = 2_000_000;

export type XlsxOfficeOp = Extract<OfficeOp, { kind: `xlsx_${string}` }>;
export type XlsxRangeValuesOp = Extract<OfficeOp, { kind: typeof XLSX_OP_SET_RANGE_VALUES }>;
export type XlsxValueOp = Extract<
  OfficeOp,
  {
    kind:
      | typeof XLSX_OP_SET_CELL_VALUE
      | typeof XLSX_OP_SET_CELL_FORMULA
      | typeof XLSX_OP_SET_RANGE_VALUES;
  }
>;
/** 只在会话里用的反向 op（Rust `XlsxSessionRestoreOp`）。 */
export type XlsxSessionRestoreOp = GeneratedXlsxSessionRestoreOp;
/** 会话 edit 收发的 op（Rust `XlsxEditOp`）：用户动作只产出 xlsx_* 变体，worker 也只回 xlsx_* 或回滚。 */
export type XlsxEditOp = GeneratedXlsxEditOp;

export type XlsxRange = { r0: number; c0: number; r1: number; c1: number };

const VALUE_KINDS: ReadonlySet<string> = new Set([
  XLSX_OP_SET_CELL_VALUE,
  XLSX_OP_SET_CELL_FORMULA,
  XLSX_OP_SET_RANGE_VALUES,
]);

/** 只改格子值的 op（压缩时可被后面的覆盖掉）；其余 xlsx op 都按结构类处理，严格保序。 */
export function isValueOp(op: XlsxEditOp): op is XlsxValueOp {
  return VALUE_KINDS.has(op.kind);
}

export function isSessionOnlyOp(op: XlsxEditOp): op is XlsxSessionRestoreOp {
  return op.kind === XLSX_OP_SESSION_RESTORE;
}

/** 能进 ChangeSet 的 xlsx op（不含回滚）。 */
export function isXlsxOfficeOp(op: XlsxEditOp): op is XlsxOfficeOp {
  return op.kind.startsWith("xlsx_") && !isSessionOnlyOp(op);
}

/** "B2" / "B2:D10"（任意对角）→ 归一化区间；不合法返回 null。 */
export function parseRange(text: string): XlsxRange | null {
  const [first, second = first, extra] = text.split(":");
  if (extra !== undefined || !first) return null;
  const a = parseCellRef(first);
  const b = parseCellRef(second);
  if (!a || !b) return null;
  return {
    r0: Math.min(a.rowIndex, b.rowIndex),
    c0: Math.min(a.colIndex, b.colIndex),
    r1: Math.max(a.rowIndex, b.rowIndex),
    c1: Math.max(a.colIndex, b.colIndex),
  };
}

export function rangeText(range: XlsxRange): string {
  const start = cellRef(range.r0, range.c0);
  return range.r0 === range.r1 && range.c0 === range.c1
    ? start
    : `${start}:${cellRef(range.r1, range.c1)}`;
}

export function rangeCellCount(range: XlsxRange): number {
  return (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
}

export function rangeContains(outer: XlsxRange, inner: XlsxRange): boolean {
  return (
    outer.r0 <= inner.r0 && outer.c0 <= inner.c0 && outer.r1 >= inner.r1 && outer.c1 >= inner.c1
  );
}

/** 改值 op 写到的区间；地址不合法返回 null（交给 worker 报错，不在前端吞掉）。 */
export function valueOpRange(op: XlsxEditOp): XlsxRange | null {
  if (op.kind === XLSX_OP_SET_RANGE_VALUES) return parseRange(op.range);
  if (op.kind === XLSX_OP_SET_CELL_VALUE || op.kind === XLSX_OP_SET_CELL_FORMULA)
    return parseRange(op.cell);
  return null;
}

export function rangeValuesOp(
  sheetId: string,
  range: XlsxRange,
  values: string[][],
): XlsxRangeValuesOp {
  return { kind: XLSX_OP_SET_RANGE_VALUES, sheet_id: sheetId, range: rangeText(range), values };
}
