//! PPTX 批注：inspect 只读模型（`slides[].comments`）与写入 op 参数（`OfficeOp::Pptx*Comment`）。
//! worker 侧读写在 `office-worker/pptx-comments-*.mjs`。
//!
//! - 两种格式都读：经典批注（ECMA-376 `p:cmLst`）与新版批注（MS-PPTX `p188:cmLst`）。
//! - 新增批注跟随文件里已有的格式；文件里没有批注时写经典格式（worker 常量 `PPTX_COMMENT_NEW_FORMAT`）。
//! - `comment_id`：经典 `<authorId>-<idx>`，新版为 GUID；回复的 `parent_id` 指向根批注。
//! - 坐标一律是相对幻灯片左上角的 EMU。经典格式没有「已解决」，对它 `pptx_set_comment_done`
//!   返回 `OFFICE_OP_UNSUPPORTED`；批注不存在 `OFFICE_TARGET_NOT_FOUND`；参数不合法 `OFFICE_OP_INVALID`。

use serde::{Deserialize, Serialize};
use specta::Type;

/// inspect 的一条批注或回复（扁平列表，回复带 `parent_id`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxComment {
    pub comment_id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    /// `legacy`（经典）或 `modern`（新版）。
    pub format: String,
    pub author: String,
    #[serde(default)]
    pub initials: String,
    /// ISO 8601；文件里没写时为 null。
    #[serde(default)]
    pub date: Option<String>,
    pub text: String,
    /// 已解决（只有新版格式会是 true；回复跟随根批注）。
    #[serde(default)]
    pub resolved: bool,
    pub x_emu: i64,
    pub y_emu: i64,
    /// 新版批注锚定的对象 `shape_id`（经典格式与锚在幻灯片上的批注为 null）。
    #[serde(default)]
    pub anchor_shape_id: Option<String>,
}

/// `pptx_add_comment`：位置优先用 `x_emu` / `y_emu`（相对幻灯片左上角），否则放在 `shape_id`
/// 对象的左上角，都没给就放在幻灯片左上角。`text` 里的 `\n` 分段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxAddCommentOp {
    pub slide_index: usize,
    pub author: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_emu: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_emu: Option<i64>,
    /// ISO 8601，缺省为保存时的本地时间。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// `pptx_reply_comment`：回复 `parent_id`（回复的回复会挂到同一根批注下）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxReplyCommentOp {
    pub slide_index: usize,
    pub parent_id: String,
    pub author: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// `pptx_update_comment`：改批注或回复的正文。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxUpdateCommentOp {
    pub slide_index: usize,
    pub comment_id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// `pptx_set_comment_done`：标记 / 取消已解决（只支持新版格式）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxSetCommentDoneOp {
    pub slide_index: usize,
    pub comment_id: String,
    pub done: bool,
}

/// `pptx_delete_comment`：删根批注连同回复，或只删一条回复。Agent 入口拒绝（需用户审批）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxDeleteCommentOp {
    pub slide_index: usize,
    pub comment_id: String,
}

#[cfg(test)]
#[path = "pptx_comment_types_tests.rs"]
mod tests;
