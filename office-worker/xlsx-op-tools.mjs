/**
 * 批 3 表格工具的 12 个 op 处理器，形状按批 2 的 op 注册表（设计附录 A.7）：
 * `{ kind, scope: "parts", apply(parts, op, ctx) -> { layoutChanged: string[], sheetsChanged: boolean } }`。
 * apply 只经 XlsxParts 同步读写，不写 inverse（撤销由 XlsxParts 的快照负责）。
 * 字段见 src-tauri/src/office_worker/xlsx_op_types.rs；Python 侧清单在 python/app/office_xlsx/constants.py。
 * import 本文件时自己登记全部 12 个（xlsx-op-kinds.mjs 的「批 3」段只 import 本文件）。
 */

import { copyRangeStyle, setRangeStyle } from "./xlsx-op-format.mjs";
import { renameSheet } from "./xlsx-op-rename.mjs";
import { replaceText } from "./xlsx-op-replace.mjs";
import { sortRange } from "./xlsx-op-sort.mjs";
import { applyStructureOp } from "./xlsx-op-structure.mjs";
import { setColWidth, setFreeze, setRowHeight } from "./xlsx-op-view.mjs";
import { registerXlsxOp } from "./xlsx-op-registry.mjs";
import { REF_AXIS, REF_CHANGE } from "./xlsx-ref-shift.mjs";

export const XLSX_TOOL_OP = Object.freeze({
  INSERT_ROWS: "xlsx_insert_rows",
  DELETE_ROWS: "xlsx_delete_rows",
  INSERT_COLS: "xlsx_insert_cols",
  DELETE_COLS: "xlsx_delete_cols",
  RENAME_SHEET: "xlsx_rename_sheet",
  SET_RANGE_STYLE: "xlsx_set_range_style",
  COPY_RANGE_STYLE: "xlsx_copy_range_style",
  SORT_RANGE: "xlsx_sort_range",
  SET_FREEZE: "xlsx_set_freeze",
  SET_COL_WIDTH: "xlsx_set_col_width",
  SET_ROW_HEIGHT: "xlsx_set_row_height",
  REPLACE_TEXT: "xlsx_replace_text",
});

const structure = (axis, mode) => (parts, op, ctx) => applyStructureOp(parts, op, ctx, axis, mode);

const APPLY = Object.freeze({
  [XLSX_TOOL_OP.INSERT_ROWS]: structure(REF_AXIS.ROW, REF_CHANGE.INSERT),
  [XLSX_TOOL_OP.DELETE_ROWS]: structure(REF_AXIS.ROW, REF_CHANGE.DELETE),
  [XLSX_TOOL_OP.INSERT_COLS]: structure(REF_AXIS.COL, REF_CHANGE.INSERT),
  [XLSX_TOOL_OP.DELETE_COLS]: structure(REF_AXIS.COL, REF_CHANGE.DELETE),
  [XLSX_TOOL_OP.RENAME_SHEET]: renameSheet,
  [XLSX_TOOL_OP.SET_RANGE_STYLE]: setRangeStyle,
  [XLSX_TOOL_OP.COPY_RANGE_STYLE]: copyRangeStyle,
  [XLSX_TOOL_OP.SORT_RANGE]: sortRange,
  [XLSX_TOOL_OP.SET_FREEZE]: setFreeze,
  [XLSX_TOOL_OP.SET_COL_WIDTH]: setColWidth,
  [XLSX_TOOL_OP.SET_ROW_HEIGHT]: setRowHeight,
  [XLSX_TOOL_OP.REPLACE_TEXT]: replaceText,
});

/** 会改公式值的 op（删掉被引用的格、行换位置、改常量）：按路径保存后要重算公式缓存值（注册表 recalcAfter）。
 *  插入行列只是整体平移、值不变；样式、冻结、列宽行高、改表名都不改值。 */
const RECALC_AFTER = new Set([
  XLSX_TOOL_OP.DELETE_ROWS,
  XLSX_TOOL_OP.DELETE_COLS,
  XLSX_TOOL_OP.SORT_RANGE,
  XLSX_TOOL_OP.REPLACE_TEXT,
]);

const handlerOf = (kind, apply) => Object.freeze({ kind, scope: "parts", apply, recalcAfter: RECALC_AFTER.has(kind) });

/** kind → 注册表处理器。 */
export const XLSX_TOOL_HANDLERS = Object.freeze(
  Object.fromEntries(Object.entries(APPLY).map(([kind, apply]) => [kind, handlerOf(kind, apply)])),
);

for (const handler of Object.values(XLSX_TOOL_HANDLERS)) registerXlsxOp(handler);
