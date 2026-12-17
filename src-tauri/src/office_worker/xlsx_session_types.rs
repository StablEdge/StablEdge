//! Excel Canvas 会话协议（`xlsx.session.*`）的跨进程类型，冻结稿见
//! `uiux-1118/xlsx-canvas/Excel-Canvas详细设计-11-18.md` 附录 A.1。
//!
//! 约定（A.0）：行列一律 0 基；区间闭区间且已归一化；像素按 100% 缩放的 CSS 像素；
//! 字段 camelCase。worker 的返回结构以这里为准，改字段走附录 A.8 登记。
//! query 的联合类型在 `xlsx_session_query_types.rs`，对象模型（A.5）在 `xlsx_session_object_types.rs`；
//! edit 的请求 / 结果归批 2（`xlsx_session_edit_types.rs`）。
//!
//! 门控逐项分：开、查、关用到的类型（终端桥 `/doc find` 也用）和 `XlsxBlockRow`（及其单元格类型，
//! `xlsx_read_range` 复用）两种宿主都编；排版、取块、条件格式命中和对象模型只在 `gui` 下编。

use serde::{Deserialize, Serialize};
use specta::Type;

#[cfg(feature = "gui")]
use super::xlsx_types::{
    XlsxAutoFilter, XlsxColumnWidth, XlsxConditionalFormat, XlsxMergeRange, XlsxRowHeight,
};
use super::xlsx_types::{XlsxCellStyle, XlsxDxfStyle};

#[cfg(feature = "gui")]
pub use super::xlsx_session_object_types::*;
pub use super::xlsx_session_query_types::*;

/// 闭区间单元格范围（0 基，r0 ≤ r1、c0 ≤ c1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRange {
    pub r0: u32,
    pub c0: u32,
    pub r1: u32,
    pub c1: u32,
}

/// 闭区间行 / 列段（0 基）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSpan {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxDir {
    Up,
    Down,
    Left,
    Right,
}

// ---- open ----

/// `session_id` 有值且仍在会话表里时原地换底稿（批 2 保存后用）：id 和 rev 不变，丢派生缓存。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSessionOpenRequest {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSessionOpenResult {
    pub session_id: String,
    /// 整份文件字节的 SHA-256，小写十六进制；批 2 保存时作 `base_hash`。
    pub file_hash: String,
    pub byte_size: u64,
    pub modified_ms: Option<u64>,
    /// 新开时为 0；原地换底稿时保持原值。
    pub rev: u32,
    pub block_rows: u32,
    pub block_cols: u32,
    /// 按 workbook.xml `<sheets>` 的顺序。
    pub sheets: Vec<XlsxSheetMeta>,
    /// 下标 = 样式号 `s`；0 号是默认样式。
    pub styles: Vec<XlsxCellStyle>,
    pub dxfs: Vec<XlsxDxfStyle>,
    pub default_font: XlsxDefaultFont,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxDefaultFont {
    pub family: String,
    pub size_pt: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetMeta {
    pub sheet_id: String,
    pub name: String,
    pub visibility: XlsxSheetVisibility,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxSheetVisibility {
    Visible,
    Hidden,
    VeryHidden,
}

// ---- layout ----

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxLayoutRequest {
    pub session_id: String,
    pub sheet_id: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetLayout {
    pub sheet_id: String,
    pub rev: u32,
    /// 用到的范围（含只有格式的格），不是 Excel 上限。
    pub row_count: u32,
    pub col_count: u32,
    pub default_row_height_px: f64,
    pub default_col_width_px: f64,
    pub col_widths: Vec<XlsxColumnWidth>,
    /// 只含显式行高。
    pub row_heights: Vec<XlsxRowHeight>,
    pub hidden_rows: Vec<XlsxSpan>,
    pub hidden_cols: Vec<XlsxSpan>,
    pub merges: Vec<XlsxMergeRange>,
    pub freeze: Option<XlsxFreeze>,
    pub auto_filter: Option<XlsxAutoFilter>,
    /// 只给规则，命中结果随块走（`XlsxBlock::cf`）。
    pub conditional_formats: Vec<XlsxConditionalFormat>,
    pub objects: Vec<XlsxSheetObject>,
    pub show_grid_lines: bool,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFreeze {
    pub rows: u32,
    pub cols: u32,
    pub top_row: u32,
    pub left_col: u32,
}

// ---- readBlocks ----

/// `br = floor(r / blockRows)`，`bc = floor(c / blockCols)`。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBlockKey {
    pub sheet_id: String,
    pub br: u32,
    pub bc: u32,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadBlocksRequest {
    pub session_id: String,
    /// 一次最多 `XLSX_SESSION_MAX_BLOCKS_PER_READ` 个。
    pub blocks: Vec<XlsxBlockKey>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadBlocksResult {
    pub rev: u32,
    pub blocks: Vec<XlsxBlock>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBlock {
    pub key: XlsxBlockKey,
    pub rev: u32,
    pub rows: Vec<XlsxBlockRow>,
    pub cf: Vec<XlsxCfHit>,
}

/// 只含有内容或有样式的格；`r`、`c` 是整表绝对坐标。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBlockRow {
    pub r: u32,
    pub cells: Vec<XlsxBlockCell>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBlockCell {
    pub c: u32,
    /// 样式号。
    pub s: u32,
    pub t: XlsxCellType,
    /// 显示值（已套数字格式）。
    pub v: String,
    /// 编辑时显示的原值，只在和 `v` 不同时给。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub e: Option<String>,
    /// 数值（t 为 n / d / b 时）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub n: Option<f64>,
    /// 公式，不带 `=`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub f: Option<String>,
    /// `t = img` 时的 mediaId（包内路径）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub img: Option<String>,
}

/// 数字 / 文本 / 布尔 / 错误 / 日期 / 单元格内图片。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum XlsxCellType {
    #[serde(rename = "n")]
    Number,
    #[serde(rename = "s")]
    Text,
    #[serde(rename = "b")]
    Bool,
    #[serde(rename = "e")]
    Error,
    #[serde(rename = "d")]
    Date,
    #[serde(rename = "img")]
    Image,
}

/// 条件格式在块内的命中结果。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfHit {
    pub r: u32,
    pub c: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub dxf: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub bar: Option<XlsxCfBar>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfBar {
    pub ratio: f64,
    pub color: String,
}

// ---- close ----

/// 返回 null；会话已不存在也算成功。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCloseRequest {
    pub session_id: String,
}
