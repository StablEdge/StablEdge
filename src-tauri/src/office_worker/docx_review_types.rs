//! DOCX 批注与修订的只读模型：office-worker `docx.inspect` 的可选字段（worker 侧见
//! `office-worker/docx-review.mjs`），由 `types.rs` 的 `DocxInspectResult` / `DocxBlock` / `DocxRun` 与
//! `DocxTableRow` / `DocxTableCell` 引用。
//!
//! - 字段全部可选：文档没有批注 / 修订时 worker 不输出，宿主也不输出（`skip_serializing_if`）。
//! - 文本口径：正文 `text`（段落 / run / 单元格）是「最终版」视图下的文字——含 `w:ins`、`w:moveTo`，
//!   不含 `w:del`、`w:moveFrom`（其文字在 run 的 `deleted_text`），与写入路径（docx-run-text.mjs）读到的一致。
//! - 定位：段落 id 正文为 `p<n>`、单元格段落为 `<单元格 id>-p<n>`（如 `tbl0-r1c2-p0`），run id 为段内 `r<n>`。

use serde::{Deserialize, Serialize};
use specta::Type;

/// run / 段落标记 / 表格行的修订种类（行只会是 `Ins` / `Del`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DocxRunRevisionKind {
    Ins,
    Del,
    MoveFrom,
    MoveTo,
}

/// 一处修订的身份：`w:id` / `w:author` / `w:date`（无日期为 None）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRunRevision {
    pub kind: DocxRunRevisionKind,
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub date: Option<String>,
    /// move 区间名（`w:moveFromRangeStart` / `w:moveToRangeStart` 的 `w:name`），同名两端是同一次移动。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_name: Option<String>,
}

/// 格式修订的一项属性差异：`property` 是 OOXML 子元素本地名（b / sz / jc / shd …），
/// 值是属性串（如 `val=20`），无属性的开关元素为 `on`，缺席为 None。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxPropertyChange {
    pub property: String,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub after: Option<String>,
}

/// 格式修订（rPrChange / pPrChange / tcPrChange / trPrChange / tblPrChange / sectPrChange）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxFormatChange {
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub date: Option<String>,
    /// 修订前属性的一行摘要（如 `i, sz(val=20)`），没有旧属性时为空串。
    #[serde(default)]
    pub before: String,
    #[serde(default)]
    pub changes: Vec<DocxPropertyChange>,
}

// 变体名去掉公共前缀 `Cell`（clippy `enum_variant_names`），线上名仍是 `cellIns` / `cellDel` / `cellMerge`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum DocxCellRevisionKind {
    #[serde(rename = "cellIns")]
    Ins,
    #[serde(rename = "cellDel")]
    Del,
    #[serde(rename = "cellMerge")]
    Merge,
}

/// 单元格修订（`w:tcPr/w:cellIns|w:cellDel|w:cellMerge`）；合并修订另带 `w:vMerge` / `w:vMergeOrig`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxCellRevision {
    pub kind: DocxCellRevisionKind,
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_merge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_merge_orig: Option<String>,
}

/// 文档里的一个位置：`offset` 是该段最终版 `text` 里的字符偏移（UTF-16）。
/// 区间起点的 `run_id` 是其后第一个 run，终点是其前最后一个 run；段里没有对应 run 时为 None。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxReviewPosition {
    pub block_id: String,
    pub paragraph_id: String,
    #[serde(default)]
    pub run_id: Option<String>,
    pub offset: i32,
}

/// 批注锚点：commentRangeStart / commentRangeEnd（可跨段落、跨 run）与 commentReference 所在位置。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxCommentAnchor {
    pub start: DocxReviewPosition,
    pub end: DocxReviewPosition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<DocxReviewPosition>,
}

/// 一条批注（comments.xml）。回复关系、已解决来自 commentsExtended.xml，durable id 来自 commentsIds.xml。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxComment {
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub initials: String,
    #[serde(default)]
    pub date: Option<String>,
    /// 各段最终版文字以 `\n` 连接。
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub paragraphs: Vec<String>,
    #[serde(default)]
    pub done: bool,
    /// 被回复的批注 id（`w15:paraIdParent` 换算）；顶层批注为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub para_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub durable_id: Option<String>,
    /// 正文里找不到锚点（如批注在页眉页脚）时为 None。
    #[serde(default)]
    pub anchor: Option<DocxCommentAnchor>,
}

/// 作者身份（people.xml）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxPerson {
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
}

/// 修订汇总里的种类：run 内容、段落标记（mark*）、格式、表格行 / 单元格、节属性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DocxRevisionKind {
    Ins,
    Del,
    MoveFrom,
    MoveTo,
    MarkIns,
    MarkDel,
    MarkMoveFrom,
    MarkMoveTo,
    RunFormat,
    MarkFormat,
    ParagraphFormat,
    TableFormat,
    RowIns,
    RowDel,
    RowFormat,
    CellIns,
    CellDel,
    CellMerge,
    CellFormat,
    SectionFormat,
}

/// 修订汇总的一项（文档顺序）：每个修订元素一项，`key`（`rev<n>`）在本次 inspect 内唯一；
/// `id` 是 `w:id`，个别生成器会重复，定位请连同位置字段一起用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRevision {
    pub key: String,
    pub kind: DocxRevisionKind,
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub date: Option<String>,
    /// 所在顶层块（`p<n>` / `tbl<n>`）；文末 body 级节属性修订为 None。
    #[serde(default)]
    pub block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paragraph_id: Option<String>,
    /// 内容修订覆盖的 run。用 Option 而不是空 Vec：specta 只把 `Option::is_none` 生成为可选。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_id: Option<String>,
    /// 内容修订涉及的文字：插入取最终版文字，删除取被删文字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_name: Option<String>,
    /// 节属性修订所在的节（与 `sections` 下标同序）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_index: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_change: Option<DocxFormatChange>,
}

#[cfg(test)]
#[path = "docx_review_types_tests.rs"]
mod tests;
