//! DOCX 表格行、单元格及其样式类型（office-worker `docx.inspect` 的 `rows[]` / `rows[].cells[]`），
//! 以及浮动表格的定位（表格块的 `floating`）。
//! 从 `types.rs` 原样拆出（单文件行数基线），由 `types.rs` 再导出，类型名与序列化形状不变。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::docx_review_types::{DocxCellRevision, DocxFormatChange, DocxRunRevision};
use super::types::DocxBlock;

/// 表格行。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableRow {
    pub id: String,
    #[serde(default)]
    pub height_twips: Option<i32>,
    /// w:trHeight/@w:hRule：exact / auto；缺省 atLeast 时不输出。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_rule: Option<String>,
    /// w:tblHeader（标题行跨页重复）；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<bool>,
    /// w:cantSplit（行不跨页）；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cant_split: Option<bool>,
    pub cells: Vec<DocxTableCell>,
    /// 行插入 / 删除修订（w:trPr/w:ins|w:del，kind 只会是 ins / del）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<DocxRunRevision>,
    /// 行属性修订（w:trPrChange）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_change: Option<DocxFormatChange>,
}

/// 浮动表格的定位（w:tblPr/w:tblpPr）。属性是文件原值（长度为 twips），没写的缺省；
/// 缺省值由版面层按 WPS 实测结算。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableFloat {
    /// w:horzAnchor / w:vertAnchor：text / margin / page。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_anchor: Option<String>,
    /// w:tblpX / w:tblpY：相对锚点的偏移。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_twips: Option<i32>,
    /// w:tblpXSpec：left / center / right / inside / outside；w:tblpYSpec：top / center / bottom / inside /
    /// outside / inline。写了时优先于偏移。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_align: Option<String>,
    /// w:leftFromText / rightFromText / topFromText / bottomFromText：与正文的距离。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_from_text_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right_from_text_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_from_text_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom_from_text_twips: Option<i32>,
    /// w:tblOverlap：never / overlap；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlap: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableCell {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub grid_span: Option<i32>,
    #[serde(default)]
    pub style: DocxTableCellStyle,
    /// 单元格内 run 级内容（只含 Paragraph 块），段落 id 为 `<单元格 id>-p<n>`；worker 总是输出。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paragraphs: Option<Vec<DocxBlock>>,
    /// 单元格含嵌套表格时的全部块（段落 + 表格，按文档顺序）；没有嵌套表格时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<DocxBlock>>,
    /// w:vMerge：restart / continue；没有纵向合并时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_merge: Option<String>,
    /// 单元格修订（w:tcPr/w:cellIns|w:cellDel|w:cellMerge）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<DocxCellRevision>,
    /// 单元格属性修订（w:tcPrChange）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_change: Option<DocxFormatChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocxCellBorder {
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub size_eighth_pt: Option<i32>,
    #[serde(default)]
    pub style: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableCellStyle {
    #[serde(default)]
    pub border_top: Option<DocxCellBorder>,
    #[serde(default)]
    pub border_left: Option<DocxCellBorder>,
    #[serde(default)]
    pub border_bottom: Option<DocxCellBorder>,
    #[serde(default)]
    pub border_right: Option<DocxCellBorder>,
    /// 对角线边框（斜线表头）：tl2br=左上→右下，tr2bl=右上→左下。
    #[serde(default)]
    pub border_tl2br: Option<DocxCellBorder>,
    #[serde(default)]
    pub border_tr2bl: Option<DocxCellBorder>,
    #[serde(default)]
    pub shading_color: Option<String>,
    #[serde(default)]
    pub width_twips: Option<i32>,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub size_half_pt: Option<i32>,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub line_twips: Option<i32>,
    #[serde(default)]
    pub line_rule: Option<String>,
    #[serde(default)]
    pub padding_top_twips: Option<i32>,
    #[serde(default)]
    pub padding_right_twips: Option<i32>,
    #[serde(default)]
    pub padding_bottom_twips: Option<i32>,
    #[serde(default)]
    pub padding_left_twips: Option<i32>,
    /// w:vAlign：top / center / bottom；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical_align: Option<String>,
}
