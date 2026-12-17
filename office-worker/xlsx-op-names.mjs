/**
 * 现有 xlsx op 的 kind 名（和 Rust `OfficeOp`、Python `office_xlsx/constants.py` 一致）。
 * 批 3、批 4 新增的 kind 写在各自的处理器文件里，不往这里加，避免几批同时改一个常量表。
 */

export const XLSX_OP = Object.freeze({
  SET_CELL_VALUE: "xlsx_set_cell_value",
  SET_CELL_FORMULA: "xlsx_set_cell_formula",
  SET_RANGE_VALUES: "xlsx_set_range_values",
  ADD_SHEET: "xlsx_add_sheet",
  DELETE_SHEET: "xlsx_delete_sheet",
});
