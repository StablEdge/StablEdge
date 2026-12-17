//! `xlsx.session.query` 的请求 / 结果联合类型（附录 A.1，serde tag = `kind`）。
//!
//! worker 侧按 kind 查登记表分发（`xlsx-session-query.mjs`），没有登记的 kind 返回
//! `OFFICE_XLSX_NOT_IMPLEMENTED`。归属：edge / stats / rangeText / media / filterValues /
//! filterRows / sheets 批 1，find 批 3，readRange 批 4。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::xlsx_session_types::{XlsxBlockRow, XlsxDir, XlsxRange, XlsxSheetMeta, XlsxSpan};

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxQueryRequest {
    pub session_id: String,
    pub query: XlsxQuery,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum XlsxQuery {
    Edge(XlsxEdgeQuery),
    Stats(XlsxRangesQuery),
    RangeText(XlsxRangesQuery),
    Media(XlsxMediaQuery),
    FilterValues(XlsxFilterValuesQuery),
    FilterRows(XlsxFilterRowsQuery),
    Find(XlsxFindQuery),
    ReadRange(XlsxReadRangeQuery),
    /// 当前表清单（编辑回包 sheets_changed 后刷新标签用）。
    Sheets,
}

/// Ctrl+方向键：从 (row, col) 往 dir 找数据边界。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEdgeQuery {
    pub sheet_id: String,
    pub row: u32,
    pub col: u32,
    pub dir: XlsxDir,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRangesQuery {
    pub sheet_id: String,
    pub ranges: Vec<XlsxRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxMediaQuery {
    pub media_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFilterValuesQuery {
    pub sheet_id: String,
    pub col: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub search: Option<String>,
    pub limit: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFilterRowsQuery {
    pub sheet_id: String,
    pub filters: Vec<XlsxColumnFilter>,
}

/// `values` 为 null 表示这一列不筛。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxColumnFilter {
    pub col: u32,
    pub values: Option<Vec<String>>,
    pub blanks: bool,
}

/// 批 3：`sheet_id` 为 null 时查整个工作簿；`limit` 默认 1000，超出 `truncated = true`。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFindQuery {
    pub sheet_id: Option<String>,
    pub range: Option<XlsxRange>,
    pub text: String,
    pub match_case: bool,
    pub whole_cell: bool,
    pub look_in: XlsxFindLookIn,
    pub limit: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxFindLookIn {
    Values,
    Formulas,
}

/// 批 4：Agent `read_range` 复用。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadRangeQuery {
    pub sheet_id: String,
    pub range: XlsxRange,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum XlsxQueryResult {
    Edge(XlsxEdgeResult),
    Stats(XlsxStatsResult),
    RangeText(XlsxRangeTextResult),
    Media(XlsxMediaResult),
    FilterValues(XlsxFilterValuesResult),
    FilterRows(XlsxFilterRowsResult),
    Find(XlsxFindResult),
    ReadRange(XlsxReadRangeResult),
    Sheets(XlsxSheetsResult),
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetsResult {
    pub sheets: Vec<XlsxSheetMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEdgeResult {
    pub row: u32,
    pub col: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxStatsResult {
    pub count: u32,
    pub numeric_count: u32,
    pub sum: f64,
    pub average: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRangeTextResult {
    pub tsv: String,
    pub html: String,
    pub cell_count: u32,
}

/// `too_large` 为 true 时 `base64` 为空串，前端画占位。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxMediaResult {
    pub media_id: String,
    pub mime: String,
    pub base64: String,
    pub byte_size: u64,
    pub too_large: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFilterValuesResult {
    pub values: Vec<XlsxFilterValue>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFilterValue {
    pub text: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFilterRowsResult {
    pub visible_rows: Vec<XlsxSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFindResult {
    pub hits: Vec<XlsxFindHit>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFindHit {
    pub sheet_id: String,
    pub r: u32,
    pub c: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadRangeResult {
    pub rows: Vec<XlsxBlockRow>,
}
