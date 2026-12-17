/**
 * 批 4 和批 1 / 批 2 的对接点：所有「按现有接口先写、之后要对齐」的地方都只记在本文件里。
 *
 * 状态：①③ 批 1 已同意（A.8「11-20 16:1x」，feat/xlsx-canvas ccb22df90）；② 批 2 已同意（「11-20 16:2x」）。
 * 1. 批 1：XlsxGridApi.axes() 整表行列布局。移动 / 缩放要把像素换回锚点（twoCell 落到哪一格、格内偏移多少）。
 *    口径：逻辑像素（zoom = 1、表格坐标，不含表头、不扣滚动），隐藏和筛掉的行列 size = 0，
 *    indexAt 夹到 [0, 最后一个]；布局没取到时返回 null，这时不画手柄、不能拖和微移，删除照常。
 * 2. 批 2：提交 op 由 XlsxEditorBody 传 ctx.runOps = (ops) => edit.run(ops)；失败时批 2 报错并 reject，
 *    撤销和保存走批 2 的栈。没传时对象选择框只读、不画填充柄。结构类 op（移动 / 删除对象）在批 2
 *    接上快照撤销前 run 会 reject；填充（xlsx_fill_range）和清空（xlsx_set_range_values）是改值 op。
 * 3. 批 1：高对比配色。canvas/canvasTheme.ts 归批 1，批 4 不改；批 1 实现时两处各加一行：
 *    readCanvasPalette() 开头 `const forced = readForcedCanvasPalette(); if (forced) return forced;`；
 *    refreshPalette() 的订阅处加 `subscribeForcedColors(refreshPalette)`（都在 forcedColorsPalette.ts）。
 * 4. 批 2（待确认，11-20 18:3x 提）：公式引用着色与点选。useXlsxPolishGridProps 另返回 formulaPoint 和
 *    renderFormulaUnderlay（XlsxEditorBody 和 renderZoomControl 一样先解构出来，不展开到网格上）。编辑框：
 *    文本或光标变了调 formulaPoint.update({text, caret, sheetId, row, col, arrowKeys, apply})，退出编辑调 update(null)；
 *    apply(text, caret) 写回文本、拿回焦点、设光标；onBlur 先问 formulaPoint.isActive()，为 true 不提交；
 *    keydown 先给 formulaPoint.handleKey(e)，返回 true 就 preventDefault 并不再处理。彩色字已接（批 2 6bf2c567d）：
 *    格内编辑框和编辑栏的文字设透明，下面垫 renderFormulaUnderlay({ text })。
 * 5. 批 2（约定 11-19，11-20 写实）：剪切搬动。画布粘贴先调 onPasteCut({ sheetId, row, col })（目标左上角，0 基）：
 *    返回 null = 没有剪切虚线框，照普通粘贴；返回 op 数组（原地粘贴时为空）= 拿去 edit.run，不再读剪贴板。
 *    虚线框和选区由批 4 在返回前处理（去掉虚线框、选中目标区，和 Excel 一样不等结果）；搬动失败由批 2 提示。
 */
import type { OfficeOp, XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import type { XlsxRangeValuesOp } from "../data/editOps";
import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxMoveRangeOp } from "./cutMove";
import type { XlsxFillRangeOp } from "./fillHandle";
import type { XlsxAxisLike } from "./objectAnchor";

export type XlsxGridAxes = { cols: XlsxAxisLike; rows: XlsxAxisLike };

/** 批 4 发出的对象 op（只有顶层对象，组合里的子对象 worker 会报 OFFICE_OP_INVALID）。 */
export type XlsxObjectOp = Extract<OfficeOp, { kind: "xlsx_move_object" | "xlsx_delete_object" }>;
/** 工具栏插入图片（字节直接交 worker，见 insertImage.ts）。 */
export type XlsxInsertImageOp = Extract<OfficeOp, { kind: "xlsx_insert_image" }>;
/** 批 4 经 runOps 发的全部 op（剪切搬动的 op 由批 2 的粘贴拿去执行，见 ⑤）。 */
export type XlsxPolishOp =
  | XlsxObjectOp
  | XlsxInsertImageOp
  | XlsxFillRangeOp
  | XlsxRangeValuesOp
  | XlsxMoveRangeOp;
export type XlsxRunOps = (ops: XlsxPolishOp[]) => Promise<void>;

/** 整张表的行列布局（逻辑像素）；布局还没取到时返回 null。 */
export function gridAxes(api: XlsxGridApi): XlsxGridAxes | null {
  return api.axes();
}

export function moveObjectOp(
  sheetId: string,
  object: XlsxSheetObject,
  anchor: XlsxObjectAnchor,
): XlsxObjectOp {
  return { kind: "xlsx_move_object", sheet_id: sheetId, object_id: object.id, anchor };
}

export function deleteObjectOp(sheetId: string, object: XlsxSheetObject): XlsxObjectOp {
  return { kind: "xlsx_delete_object", sheet_id: sheetId, object_id: object.id };
}
