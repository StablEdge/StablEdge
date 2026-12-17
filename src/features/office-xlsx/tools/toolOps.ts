/**
 * 表格工具（批 3）：把选区和用户动作换成 OfficeOp（附录 A.7 的 12 个 op 加增删表）。
 * 只做换算，不发请求；发送由宿主注入的 applyOps 负责（批 2 的会话 edit）。
 * 行列 0 基、闭区间；op 字段按 OfficeOp 口径：行号 1 基、列用字母、区域写 A1。
 */
import type {
  OfficeOp,
  XlsxBorderPreset,
  XlsxRange,
  XlsxStylePatch,
} from "../../../generated/commands";
import { rangeText } from "../data/editOps";
import type { XlsxCellPos } from "../interaction/selectionTypes";
import { columnLabel } from "../model/xlsxModel";

/** 一次样式类改动超过这么多格时先让用户确认（稿 1-5）。 */
export const XLSX_TOOLS_CONFIRM_CELLS = 100_000;
/** 自定义排序最多几个关键字（同 worker xlsx-op-sort.mjs 的上限以内，稿 9）。 */
export const XLSX_TOOLS_MAX_SORT_KEYS = 3;

type OpOf<K extends OfficeOp["kind"]> = Extract<OfficeOp, { kind: K }>;

/** 行或列的闭区间，0 基。 */
export type XlsxIndexSpan = { from: number; to: number };

export function rowSpanOf(range: XlsxRange): XlsxIndexSpan {
  return { from: range.r0, to: range.r1 };
}

export function colSpanOf(range: XlsxRange): XlsxIndexSpan {
  return { from: range.c0, to: range.c1 };
}

export function spanCount(span: XlsxIndexSpan): number {
  return span.to - span.from + 1;
}

// ---- 插入 / 删除行列 ----

/** 在 span 第一行上方插入同样多的行。 */
export function insertRowsOp(sheetId: string, span: XlsxIndexSpan): OpOf<"xlsx_insert_rows"> {
  return {
    kind: "xlsx_insert_rows",
    sheet_id: sheetId,
    start_row: span.from + 1,
    count: spanCount(span),
  };
}

export function deleteRowsOp(sheetId: string, span: XlsxIndexSpan): OpOf<"xlsx_delete_rows"> {
  return {
    kind: "xlsx_delete_rows",
    sheet_id: sheetId,
    start_row: span.from + 1,
    count: spanCount(span),
  };
}

/** 在 span 第一列左侧插入同样多的列。 */
export function insertColsOp(sheetId: string, span: XlsxIndexSpan): OpOf<"xlsx_insert_cols"> {
  return {
    kind: "xlsx_insert_cols",
    sheet_id: sheetId,
    start_col: columnLabel(span.from),
    count: spanCount(span),
  };
}

export function deleteColsOp(sheetId: string, span: XlsxIndexSpan): OpOf<"xlsx_delete_cols"> {
  return {
    kind: "xlsx_delete_cols",
    sheet_id: sheetId,
    start_col: columnLabel(span.from),
    count: spanCount(span),
  };
}

// ---- 冻结 ----

export type XlsxFreezeChoice = "panes" | "firstRow" | "firstCol" | "none";

/** 冻结窗格以活动格为界：冻结它上面的行、左边的列（稿 6）。 */
export function freezeOp(
  sheetId: string,
  choice: XlsxFreezeChoice,
  active: XlsxCellPos,
): OpOf<"xlsx_set_freeze"> {
  const [rows, cols] =
    choice === "panes"
      ? [active.row, active.col]
      : choice === "firstRow"
        ? [1, 0]
        : choice === "firstCol"
          ? [0, 1]
          : [0, 0];
  return { kind: "xlsx_set_freeze", sheet_id: sheetId, rows, cols };
}

/** 当前冻结对应哪个选项（下拉里打勾用）；冻结窗格不区分具体位置。 */
export function currentFreezeChoice(
  freeze: { rows: number; cols: number } | null,
): XlsxFreezeChoice {
  if (!freeze || (freeze.rows === 0 && freeze.cols === 0)) return "none";
  if (freeze.rows === 1 && freeze.cols === 0) return "firstRow";
  if (freeze.rows === 0 && freeze.cols === 1) return "firstCol";
  return "panes";
}

// ---- 列宽 / 行高 / 隐藏 ----

export function colWidthOp(
  sheetId: string,
  span: XlsxIndexSpan,
  change: { widthChars?: number; hidden?: boolean },
): OpOf<"xlsx_set_col_width"> {
  return {
    kind: "xlsx_set_col_width",
    sheet_id: sheetId,
    start_col: columnLabel(span.from),
    end_col: columnLabel(span.to),
    ...(change.widthChars !== undefined ? { width: change.widthChars } : {}),
    ...(change.hidden !== undefined ? { hidden: change.hidden } : {}),
  };
}

export function rowHeightOp(
  sheetId: string,
  span: XlsxIndexSpan,
  change: { heightPt?: number; hidden?: boolean },
): OpOf<"xlsx_set_row_height"> {
  return {
    kind: "xlsx_set_row_height",
    sheet_id: sheetId,
    start_row: span.from + 1,
    end_row: span.to + 1,
    ...(change.heightPt !== undefined ? { height_pt: change.heightPt } : {}),
    ...(change.hidden !== undefined ? { hidden: change.hidden } : {}),
  };
}

// ---- 样式 / 格式刷 ----

/** 每个选区块一条 op（批 4 的多选区）；补丁为空时不发。 */
export function rangeStyleOps(
  sheetId: string,
  ranges: readonly XlsxRange[],
  style: XlsxStylePatch,
): OpOf<"xlsx_set_range_style">[] {
  if (Object.keys(style).length === 0) return [];
  return ranges.map((range) => ({
    kind: "xlsx_set_range_style",
    sheet_id: sheetId,
    range: rangeText(range),
    style,
  }));
}

export function borderPatch(preset: XlsxBorderPreset): XlsxStylePatch {
  return { border: preset };
}

/** 格式刷 / 只粘贴格式：源按自己的大小平铺到目标；源表和目标表相同时不带 source_sheet_id。 */
export function copyStyleOp(
  source: { sheetId: string; range: XlsxRange },
  target: { sheetId: string; range: XlsxRange },
): OpOf<"xlsx_copy_range_style"> {
  return {
    kind: "xlsx_copy_range_style",
    sheet_id: target.sheetId,
    target_range: rangeText(target.range),
    source_range: rangeText(source.range),
    ...(source.sheetId !== target.sheetId ? { source_sheet_id: source.sheetId } : {}),
  };
}

// ---- 排序 ----

export type XlsxSortKeyChoice = { col: number; descending: boolean };

export function sortOp(
  sheetId: string,
  range: XlsxRange,
  keys: readonly XlsxSortKeyChoice[],
  hasHeader: boolean,
): OpOf<"xlsx_sort_range"> {
  return {
    kind: "xlsx_sort_range",
    sheet_id: sheetId,
    range: rangeText(range),
    keys: keys.map((k) => ({ col: columnLabel(k.col), descending: k.descending })),
    has_header: hasHeader,
  };
}

// ---- 工作表 ----

export function addSheetOp(name: string): OpOf<"xlsx_add_sheet"> {
  return { kind: "xlsx_add_sheet", name };
}

export function renameSheetOp(sheetId: string, newName: string): OpOf<"xlsx_rename_sheet"> {
  return { kind: "xlsx_rename_sheet", sheet_id: sheetId, new_name: newName };
}

export function deleteSheetOp(sheetId: string): OpOf<"xlsx_delete_sheet"> {
  return { kind: "xlsx_delete_sheet", sheet_id: sheetId };
}

// ---- 替换 ----

export type XlsxReplaceScope = { sheetId: string | null; range: XlsxRange | null };

export function replaceAllOp(
  scope: XlsxReplaceScope,
  find: string,
  replace: string,
  options: { matchCase: boolean; wholeCell: boolean },
): OpOf<"xlsx_replace_text"> {
  return {
    kind: "xlsx_replace_text",
    ...(scope.sheetId !== null ? { sheet_id: scope.sheetId } : {}),
    ...(scope.sheetId !== null && scope.range ? { range: rangeText(scope.range) } : {}),
    find,
    replace,
    match_case: options.matchCase,
    whole_cell: options.wholeCell,
  };
}
