//! XLSX 工作簿模型类型（office-worker `xlsx.inspect` 的返回结构）。
//! 从 `types.rs` 拆出以满足单文件行数上限；对外仍经 `types::*` 再导出。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::OfficeChangeSet;

// 批 2 的 op 参数（xlsx_edit_op_types.rs）经这里转出，types.rs 不加行（行数基线）。
pub use super::xlsx_edit_op_types::*;

/// worker `xlsx.applyChangeSet` 的入参：`xlsx_base64`（旧路径，整份来回传）与
/// `xlsx_path` + `output_path`（按路径保存，只改写改到的行）二选一，混用 worker 报 `OFFICE_OP_INVALID`。
/// `output_path` 在 tmpDir 的 `save/` 下（附录 A.7），由宿主建目录、读回后删掉。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxApplyChangeSetParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xlsx_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xlsx_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    pub change_set: OfficeChangeSet,
}

/// worker `xlsx.capabilities`（附录 A.8）：按路径保存是否可用，以及 Agent 按路径写 xlsx 时能用的 op。
/// `path_save` 为假时 `ops` 只有旧路径认的几种；sidecar 按它过滤工具说明和 op 校验。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct XlsxCapabilities {
    pub path_save: bool,
    pub ops: Vec<String>,
}

/// 旧路径返回 `xlsx_base64`；按路径保存返回 `output_path` 和写出的字节数（另有部件统计，宿主不用）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxApplyChangeSetResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xlsx_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxInspectParams {
    pub xlsx_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxInspectResult {
    pub sheets: Vec<XlsxSheet>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheet {
    pub sheet_id: String,
    pub name: String,
    pub rows: usize,
    pub cols: usize,
    pub cells: Vec<XlsxCell>,
    #[serde(default)]
    pub merges: Vec<XlsxMergeRange>,
    #[serde(default)]
    pub column_widths: Vec<XlsxColumnWidth>,
    #[serde(default)]
    pub row_heights: Vec<XlsxRowHeight>,
    /// sheetFormatPr 的默认行高（px）；行未显式给 ht 时用它。
    #[serde(default)]
    pub default_row_height_px: Option<usize>,
    /// sheetFormatPr 的默认列宽（px）；列未显式给 width 时用它。
    #[serde(default)]
    pub default_col_width_px: Option<usize>,
    /// 工作表 autoFilter 区域（0 基行列，含端点）；无筛选时为空。
    #[serde(default)]
    pub auto_filter: Option<XlsxAutoFilter>,
    /// 工作簿默认字体（styles.xml fonts[0] / theme minorFont latin）。
    #[serde(default)]
    pub default_font_family: Option<String>,
    /// 主题东亚字体（theme minorFont ea），作为 CJK 回退。
    #[serde(default)]
    pub default_font_ea: Option<String>,
    /// 默认字号（pt）。
    #[serde(default)]
    pub default_font_size: Option<f64>,
    /// 条件格式规则（数据条 / 色阶），前端据此渲染单元格背景。
    #[serde(default)]
    pub conditional_formats: Vec<XlsxConditionalFormat>,
    /// 嵌入图表（含锚点与已解析的序列数据）。
    #[serde(default)]
    pub charts: Vec<XlsxChart>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxAutoFilter {
    pub start_row: usize,
    pub end_row: usize,
    pub start_col: usize,
    pub end_col: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxConditionalFormat {
    /// 应用区间（如 `G2:G13`，可含空格分隔的多段）。
    pub sqref: String,
    /// `data_bar` / `color_scale` / `cell_style`（cellIs、expression、文本类规则）。
    pub kind: String,
    /// data_bar 的条色。
    pub color: Option<String>,
    /// color_scale 的 2~3 段颜色。
    #[serde(default)]
    pub colors: Vec<String>,
    /// cell_style：worker 侧逐格求值后命中的单元格引用列表。
    #[serde(default)]
    pub refs: Vec<String>,
    /// cell_style：命中时套用的 dxf 差异样式。
    #[serde(default)]
    pub dxf: Option<XlsxDxfStyle>,
}

/// 条件格式差异样式（styles.xml 的 dxfs 项，只保留可渲染子集）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxDxfStyle {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<String>,
    pub background_color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxChart {
    /// `line` / `bar` / `bar_h` / `pie`。
    pub kind: String,
    pub title: Option<String>,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub series: Vec<XlsxChartSeries>,
    pub anchor: XlsxChartAnchor,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxChartSeries {
    pub name: String,
    pub color: Option<String>,
    #[serde(default)]
    pub values: Vec<f64>,
    /// 饼图各数据点颜色（可空，前端回退调色板）。
    #[serde(default)]
    pub point_colors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxChartAnchor {
    /// 锚点起始列/行（0 基）与像素偏移。
    pub col: usize,
    pub col_off_px: usize,
    pub row: usize,
    pub row_off_px: usize,
    /// oneCellAnchor 的显式尺寸；twoCellAnchor 时为空，用 to 锚点计算。
    pub width_px: Option<usize>,
    pub height_px: Option<usize>,
    pub to_col: Option<usize>,
    pub to_col_off_px: Option<usize>,
    pub to_row: Option<usize>,
    pub to_row_off_px: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCell {
    pub r#ref: String,
    pub value: String,
    pub formula: Option<String>,
    pub style: Option<XlsxCellStyle>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellStyle {
    /// 数字格式代码（如 `#,##0` / `0.0%`），General 时为空。
    #[serde(default)]
    pub number_format: Option<String>,
    pub wrap_text: Option<bool>,
    pub horizontal_align: Option<String>,
    pub vertical_align: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub background_color: Option<String>,
    pub border: Option<XlsxCellBorder>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellBorder {
    pub top: Option<XlsxCellBorderSide>,
    pub right: Option<XlsxCellBorderSide>,
    pub bottom: Option<XlsxCellBorderSide>,
    pub left: Option<XlsxCellBorderSide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellBorderSide {
    pub style: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxMergeRange {
    pub r#ref: String,
    pub start_ref: String,
    pub end_ref: String,
    pub row_index: usize,
    pub col_index: usize,
    pub row_span: usize,
    pub col_span: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxColumnWidth {
    pub min_col_index: usize,
    pub max_col_index: usize,
    pub width_px: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRowHeight {
    pub row_index: usize,
    pub height_px: usize,
}
