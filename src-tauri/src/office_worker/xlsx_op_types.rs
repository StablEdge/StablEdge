//! XLSX op 的参数类型：`OfficeOp::Xlsx*` 的结构体变体（写值 / 公式 / 增删表，以及批 3 的表格工具）。
//! 字段名与发给 worker 的 JSON 一致（snake_case），`kind` 标签由 `OfficeOp` 加。
//!
//! 口径（worker `office-worker/xlsx-op-*.mjs` 与 sidecar `office_xlsx/constants.py` 同一份）：
//! - `sheet_id` 填 inspect 的 sheetId 或工作表名；行号 1 基，列用字母（"C"）；区域写 "A1:C5"。
//! - 插删行列同时平移公式引用、合并区、条件格式、自动筛选、数据验证、定义名称、图表和对象锚点；
//!   被删掉的引用变成 `#REF!`（与 Excel 一致）。平移规则只有一份实现（`xlsx-ref-shift.mjs`）。
//! - 任一 op 定位失败或参数不合法，整批不写。

use serde::{Deserialize, Serialize};
use specta::Type;

/// `xlsx_set_cell_value`：写值；`value` 以 `=` 开头按公式写，空串清值保留样式。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetCellValueOp {
    pub sheet_id: String,
    pub cell: String,
    pub value: String,
}

/// `xlsx_set_cell_formula`：写公式（可带或不带前导 `=`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetCellFormulaOp {
    pub sheet_id: String,
    pub cell: String,
    pub formula: String,
}

/// `xlsx_add_sheet`：末尾追加空白工作表。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxAddSheetOp {
    pub name: String,
}

/// `xlsx_delete_sheet`：删除工作表（不能删最后一张）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxDeleteSheetOp {
    pub sheet_id: String,
}

/// `xlsx_insert_rows` / `xlsx_delete_rows`：从 `start_row` 起插入（在它上方）或删除 `count` 行。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxRowsOp {
    pub sheet_id: String,
    pub start_row: u32,
    pub count: u32,
}

/// `xlsx_insert_cols` / `xlsx_delete_cols`：从 `start_col`（列字母）起插入（在它左侧）或删除 `count` 列。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxColsOp {
    pub sheet_id: String,
    pub start_col: String,
    pub count: u32,
}

/// `xlsx_rename_sheet`：改名，并把公式、定义名称、图表里引用这张表的前缀一起改掉。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxRenameSheetOp {
    pub sheet_id: String,
    pub new_name: String,
}

/// 水平对齐（OOXML `alignment/@horizontal`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum XlsxHAlign {
    General,
    Left,
    Center,
    Right,
    Justify,
}

/// 垂直对齐（OOXML `alignment/@vertical`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum XlsxVAlign {
    Top,
    Center,
    Bottom,
}

/// 边框预设：作用于整个区域；细实线、自动色。`none` 清掉区域内全部边框。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum XlsxBorderPreset {
    None,
    All,
    Outside,
    Top,
    Bottom,
    Left,
    Right,
}

/// 样式补丁：只改给了的字段，没给的保持每格原样。颜色写 "RRGGBB"（可带 #）；
/// `font_color` / `fill_color` 给空串表示恢复自动色 / 无填充。`num_fmt` 是 Excel 格式代码
/// （如 "#,##0.00"、"0%"、"yyyy-mm-dd"、"General"）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxStylePatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_align: Option<XlsxHAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_align: Option<XlsxVAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap_text: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<XlsxBorderPreset>,
}

/// `xlsx_set_range_style`：对区域每一格套用补丁；worker 往 styles.xml 追加 xf 并去重。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetRangeStyleOp {
    pub sheet_id: String,
    pub range: String,
    pub style: XlsxStylePatch,
}

/// `xlsx_copy_range_style`：粘贴格式 / 格式刷。把源区域每格的完整样式（含边框、数字格式）
/// 按源区域大小平铺到目标区域；源表缺省为目标表。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxCopyRangeStyleOp {
    pub sheet_id: String,
    pub target_range: String,
    pub source_range: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_sheet_id: Option<String>,
}

/// 排序键：按区域里的哪一列（列字母）、是否降序。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSortKey {
    pub col: String,
    #[serde(default)]
    pub descending: bool,
}

/// `xlsx_sort_range`：按多个键稳定排序，整行移动（值、公式、样式一起走，公式里的相对引用跟着行平移）。
/// 空格总排在最后；数字在文本前。`has_header` 为真时区域首行不参与排序。区域不能切开合并单元格。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSortRangeOp {
    pub sheet_id: String,
    pub range: String,
    pub keys: Vec<XlsxSortKey>,
    #[serde(default)]
    pub has_header: bool,
}

/// `xlsx_set_freeze`：冻结前 `rows` 行、前 `cols` 列；都为 0 取消冻结。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetFreezeOp {
    pub sheet_id: String,
    pub rows: u32,
    pub cols: u32,
}

/// `xlsx_set_col_width`：`start_col..=end_col` 设列宽（Excel 字符宽）和 / 或隐藏；两个都没给视为不合法。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetColWidthOp {
    pub sheet_id: String,
    pub start_col: String,
    pub end_col: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
}

/// `xlsx_set_row_height`：`start_row..=end_row` 设行高（磅）和 / 或隐藏；两个都没给视为不合法。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetRowHeightOp {
    pub sheet_id: String,
    pub start_row: u32,
    pub end_row: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
}

/// `xlsx_replace_text`：全部替换。只改常量格（文本 / 数字），公式格跳过；`sheet_id` 缺省为整个工作簿，
/// `range` 缺省为整张表。`whole_cell` 为真时只替换内容与 `find` 完全相同的格。没有命中不算错。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxReplaceTextOp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    pub find: String,
    pub replace: String,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub whole_cell: bool,
}

#[cfg(test)]
#[path = "xlsx_op_types_tests.rs"]
mod tests;
