/**
 * Canvas 粘贴（设计附录 A.4，批 2）：一次粘贴 → 要发的 op。
 * - 先问批 4 的 onPasteCut（剪切搬动，gridBridge ⑤）：返回数组就照它搬（原地粘贴为空数组），不再读剪贴板；
 * - 否则把剪贴板解析成输入矩阵（clipboardPaste），按选区落点发一个 xlsx_set_range_values。
 *   只粘贴值（pasteValues）只认纯文本，不看 HTML（不补文本格式的 `'`）。
 * 行列 0 基、闭区间。
 */
import { rangeValuesOp, type XlsxOfficeOp, type XlsxRange } from "../data/editOps";
import type { XlsxMoveRangeOp } from "../polish/cutMove";
import type { XlsxGridApi } from "../ui/gridTypes";
import { planPaste, readClipboardMatrix } from "./clipboardPaste";

export type XlsxClipboardData = { html: string | null; text: string | null };

export type XlsxPasteCut = (target: {
  sheetId: string;
  row: number;
  col: number;
}) => XlsxMoveRangeOp[] | null;

export type XlsxGridPaste =
  | { kind: "ops"; ops: XlsxOfficeOp[]; select: XlsxRange | null }
  | { kind: "error"; reason: "outOfBounds" | "tooLarge" }
  | { kind: "none" };

/** 粘贴的目标：活动选区；选中的是对象（图片 / 形状）时不粘到格子上。 */
export function pasteTarget(api: XlsxGridApi): XlsxRange | null {
  const sel = api.selection();
  if (sel.object) return null;
  return sel.ranges[sel.activeRange] ?? null;
}

/** 剪切搬动；返回 null 表示照普通粘贴。 */
export function cutPaste(
  api: XlsxGridApi,
  onPasteCut: XlsxPasteCut | undefined,
): XlsxGridPaste | null {
  const target = pasteTarget(api);
  if (!target || !onPasteCut) return null;
  const ops = onPasteCut({ sheetId: api.sheetId, row: target.r0, col: target.c0 });
  return ops === null ? null : { kind: "ops", ops, select: null };
}

export function valuesPaste(
  api: XlsxGridApi,
  data: XlsxClipboardData,
  valuesOnly: boolean,
): XlsxGridPaste {
  const target = pasteTarget(api);
  const matrix = readClipboardMatrix(valuesOnly ? { text: data.text } : data);
  if (!target || !matrix) return { kind: "none" };
  const plan = planPaste(target, matrix);
  if (!plan.ok) return { kind: "error", reason: plan.reason };
  return {
    kind: "ops",
    ops: [rangeValuesOp(api.sheetId, plan.range, plan.values)],
    select: plan.range,
  };
}
