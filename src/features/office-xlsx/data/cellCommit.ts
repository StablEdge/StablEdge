/**
 * 格内编辑 / 编辑栏 / Delete 产出的 op（设计 7.1～7.4，批 2），纯函数。
 * 都用 xlsx_set_range_values（编辑器录入口径：`=` 开头是公式、`'` 开头强制文本、数字 / 布尔按值），
 * values 给 1×1 时 worker 填满整片，所以 Delete 和 Ctrl+Enter 的请求体与选区大小无关。
 */
import type { XlsxRange } from "../../../generated/commands";
import { BLOCK_PENDING, type XlsxCellRead } from "./blockCacheTypes";
import { rangeValuesOp, type XlsxOfficeOp } from "./editOps";

/** 进入编辑时框里的原文：公式带 `=`，其余取编辑原值（e），没有就取显示值。 */
export function cellEditText(read: XlsxCellRead): string {
  if (read === null || read === BLOCK_PENDING) return "";
  if (read.f) return `=${read.f}`;
  return read.e ?? read.v;
}

/** 提交一格；fill = Ctrl+Enter 时的活动选区（整片填同一个输入）。 */
export function commitCellOps(
  sheetId: string,
  pos: { row: number; col: number },
  text: string,
  fill: XlsxRange | null,
): XlsxOfficeOp[] {
  const target = fill ?? { r0: pos.row, c0: pos.col, r1: pos.row, c1: pos.col };
  return [rangeValuesOp(sheetId, target, [[text]])];
}

/** 用到范围（布局的 rowCount / colCount）。 */
export type XlsxSheetExtent = { rowCount: number; colCount: number };

/** 把选区夹到用到范围里；整片在范围外返回 null（那里本来就是空的）。 */
export function clampToExtent(range: XlsxRange, extent: XlsxSheetExtent): XlsxRange | null {
  const r1 = Math.min(range.r1, extent.rowCount - 1);
  const c1 = Math.min(range.c1, extent.colCount - 1);
  if (range.r0 > r1 || range.c0 > c1) return null;
  return { r0: range.r0, c0: range.c0, r1, c1 };
}

/** Delete：清掉各选区的内容（保留样式）；先夹到用到范围，全选整表也只发用到的那片。 */
export function clearRangesOps(
  sheetId: string,
  ranges: XlsxRange[],
  extent: XlsxSheetExtent,
): XlsxOfficeOp[] {
  return ranges
    .map((range) => clampToExtent(range, extent))
    .filter((range): range is XlsxRange => range !== null)
    .map((range) => rangeValuesOp(sheetId, range, [[""]]));
}
