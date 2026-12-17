//! ChangeSet 与 OfficeOp（从 types.rs 原样搬出，守单文件行数基线；types.rs 再导出，路径不变）。
//! 各 op 的参数结构体在各自的 *_types.rs / *_ops.rs 里，经 types.rs 的再导出取用。
use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::*;
use super::xlsx_polish_ops::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeChangeSet {
    pub doc_kind: String,
    pub ops: Vec<OfficeOp>,
}

/// ChangeSet 的一个操作；`kind` 是 snake_case 变体名。docx 批注 / 修订类 op 由 worker 的 DOM 路径执行，
/// 写后校验不过整批拒写（OFFICE_WRITE_VALIDATION_FAILED）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind")]
#[serde(rename_all = "snake_case")]
pub enum OfficeOp {
    PptxReplaceText {
        slide_index: usize,
        shape_id: String,
        text: String,
    },
    PptxSetShapeStyle {
        slide_index: usize,
        shape_id: String,
        font_family: Option<String>,
        font_size_hpt: Option<i32>,
        bold: bool,
        italic: bool,
        underline: bool,
        color_hex: Option<String>,
        align: Option<String>,
    },
    PptxReplaceParagraphText {
        slide_index: usize,
        shape_id: String,
        paragraph_id: String,
        text: String,
    },
    PptxSetParagraphStyle {
        slide_index: usize,
        shape_id: String,
        paragraph_id: String,
        align: String,
    },
    PptxSetRunStyle {
        slide_index: usize,
        shape_id: String,
        paragraph_id: String,
        run_id: String,
        font_family: Option<String>,
        font_size_hpt: Option<i32>,
        bold: bool,
        italic: bool,
        underline: bool,
        color_hex: Option<String>,
    },
    PptxAddComment(PptxAddCommentOp),
    PptxReplyComment(PptxReplyCommentOp),
    PptxUpdateComment(PptxUpdateCommentOp),
    PptxSetCommentDone(PptxSetCommentDoneOp),
    PptxDeleteComment(PptxDeleteCommentOp),
    DocxReplaceParagraphText {
        paragraph_id: String,
        text: String,
        /// 修订模式：差异写成 w:ins / w:del（智能体用 DOCX_AGENT_REVISION_AUTHOR 作作者）；
        /// 缺省为直接改写，行为与以前一致。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tracked: Option<DocxTrackedChange>,
    },
    /// 批注 / 修订写入（参数类型见 docx_review_ops.rs）。逐条接受 / 拒绝的目标取自 inspect 的
    /// `revisions[]`（key + 位置字段 + 类型 / 作者 / 日期核对，对不上 OFFICE_REVISION_MISMATCH）；
    /// 全部接受 / 拒绝可按作者过滤。批注 op 的偏移是段落最终版 text 的 UTF-16 偏移。
    DocxAcceptRevision(DocxRevisionTarget),
    DocxRejectRevision(DocxRevisionTarget),
    DocxAcceptAllRevisions(DocxRevisionFilter),
    DocxRejectAllRevisions(DocxRevisionFilter),
    DocxAddComment(DocxAddCommentOp),
    DocxReplyComment(DocxReplyCommentOp),
    DocxUpdateComment(DocxUpdateCommentOp),
    DocxSetCommentDone(DocxSetCommentDoneOp),
    DocxDeleteComment(DocxDeleteCommentOp),
    /// 跨段替换（用户编辑器专用，Agent 入口拒绝），参数见 docx_review_ops.rs。
    DocxReplaceRange(DocxReplaceRangeOp),
    XlsxSetCellValue(XlsxSetCellValueOp),
    XlsxSetCellFormula(XlsxSetCellFormulaOp),
    XlsxAddSheet(XlsxAddSheetOp),
    XlsxDeleteSheet(XlsxDeleteSheetOp),
    // --- 批 3（表格工具，结构体见 xlsx_op_types.rs）---
    XlsxInsertRows(XlsxRowsOp),
    XlsxDeleteRows(XlsxRowsOp),
    XlsxInsertCols(XlsxColsOp),
    XlsxDeleteCols(XlsxColsOp),
    XlsxRenameSheet(XlsxRenameSheetOp),
    XlsxSetRangeStyle(XlsxSetRangeStyleOp),
    XlsxCopyRangeStyle(XlsxCopyRangeStyleOp),
    XlsxSortRange(XlsxSortRangeOp),
    XlsxSetFreeze(XlsxSetFreezeOp),
    XlsxSetColWidth(XlsxSetColWidthOp),
    XlsxSetRowHeight(XlsxSetRowHeightOp),
    XlsxReplaceText(XlsxReplaceTextOp),
    // --- 批 2（编辑与保存，结构体见 xlsx_edit_op_types.rs）---
    XlsxSetRangeValues(XlsxSetRangeValuesOp),
    // --- 批 4（打磨，结构体见 xlsx_polish_ops.rs）---
    XlsxFillRange(XlsxFillRangeOp),
    XlsxMoveRange(XlsxMoveRangeOp),
    XlsxDeleteObject(XlsxDeleteObjectOp),
    XlsxMoveObject(XlsxMoveObjectOp),
    XlsxInsertImage(XlsxInsertImageOp),
}
