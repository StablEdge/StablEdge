/**
 * 剪切后粘贴 = 搬动（批 4，纯函数）：有剪切虚线框时，粘贴到 target 生成一个 xlsx_move_range op。
 * 搬动规则（引用跟着走、被覆盖的变 #REF!、合并区不能切开）在 worker 的 xlsx-move-range.mjs，前端只拼 op。
 * 粘贴目标只看左上角（Excel 同样把目标区当作和源区一样大）。
 */
import type { OfficeOp } from "../../../generated/commands";
import { rangeText } from "../data/editOps";
import type { XlsxClipboardMark } from "../ui/gridTypes";
import { XLSX_OP_MOVE_RANGE } from "./constants";
import type { XlsxRangeLike } from "./rangeTypes";

export type XlsxMoveRangeOp = Extract<OfficeOp, { kind: typeof XLSX_OP_MOVE_RANGE }>;

/** 粘贴位置（0 基）。 */
export type XlsxPasteTarget = { sheetId: string; row: number; col: number };

export type XlsxCutMovePlan = {
  /** 原地粘贴时为空：什么都不做，只去掉虚线框。 */
  ops: XlsxMoveRangeOp[];
  /** 搬完后目标表上要选中的区间。 */
  select: XlsxRangeLike;
};

/** 没有剪切虚线框（没剪切或是复制）返回 null，调用方照普通粘贴处理。 */
export function cutMovePlan(
  mark: XlsxClipboardMark | null,
  target: XlsxPasteTarget,
): XlsxCutMovePlan | null {
  if (!mark?.cut) return null;
  const { range } = mark;
  const select = {
    r0: target.row,
    c0: target.col,
    r1: target.row + (range.r1 - range.r0),
    c1: target.col + (range.c1 - range.c0),
  };
  const sameSheet = mark.sheetId === target.sheetId;
  if (sameSheet && target.row === range.r0 && target.col === range.c0) return { ops: [], select };
  const op: XlsxMoveRangeOp = {
    kind: XLSX_OP_MOVE_RANGE,
    sheet_id: mark.sheetId,
    source: rangeText(range),
    dest_cell: rangeText({ r0: target.row, c0: target.col, r1: target.row, c1: target.col }),
    ...(sameSheet ? {} : { dest_sheet_id: target.sheetId }),
  };
  return { ops: [op], select };
}
