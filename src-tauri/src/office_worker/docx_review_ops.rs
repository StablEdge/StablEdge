//! DOCX 批注 / 修订写入 op 的参数类型：`OfficeOp` 的新变体（经 `office_save_docx` 的 ChangeSet 下发，
//! 落盘仍走 `write_after_baseline`），由 `types.rs` 再导出。worker 侧分派在
//! `office-worker/docx-review-write.mjs`。
//!
//! - 字段 snake_case，与 `OfficeOp` 其它变体一致；op 的标签字段是 `kind`，所以修订种类字段叫 `revision_kind`。
//! - 新字段都是可选（`Option` + `skip_serializing_if`），只有新类型里的必填字段例外。
//! - 失败码：定位核对不上 `OFFICE_REVISION_MISMATCH`；写后校验不过 `OFFICE_WRITE_VALIDATION_FAILED`；
//!   参数不合法 `OFFICE_OP_INVALID`；段落 / 批注不存在 `OFFICE_TARGET_NOT_FOUND`（见 `worker_codes.rs`）。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::docx_review_types::DocxRevisionKind;

/// 智能体写修订 / 批注时用的作者名。worker 侧镜像：`office-worker/docx-constants.mjs::AGENT_REVISION_AUTHOR`。
/// 宿主不写作者（由 worker 填），这里只给测试核对镜像值。
#[cfg(test)]
pub const DOCX_AGENT_REVISION_AUTHOR: &str = "StablEdge Agent";

/// `docx_replace_paragraph_text` 的修订模式：新旧文本的差异写成 `w:ins` / `w:del`。
/// `date` 是 ISO 8601（如 `2026-05-01T08:00:00Z`），缺省为保存时的 UTC 时间。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxTrackedChange {
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// 逐条接受 / 拒绝（`docx_accept_revision` / `docx_reject_revision`）的目标，字段取自 inspect 的
/// `revisions[]` 同名项（camelCase → snake_case）。`key`、`revision_kind`、`author` 必填，位置字段
/// （`block_id` / `paragraph_id` / `row_id` / `cell_id` / `section_index`）至少给一个；给了的字段都要与
/// 重新扫描的结果一致，否则 `OFFICE_REVISION_MISMATCH`（请重新 inspect）。移动的另一端按 `move_name` 一并处理。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxRevisionTarget {
    pub key: String,
    pub revision_kind: DocxRevisionKind,
    pub author: String,
    /// 必填、可为 null：原样回传 inspect 的 `date`（null = 修订没有日期），worker 据此核对。
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paragraph_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_id: Option<String>,
    /// 文末 body 级节属性修订没有 block_id，用它定位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_index: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_name: Option<String>,
}

/// 全部接受 / 拒绝（`docx_accept_all_revisions` / `docx_reject_all_revisions`）：`authors` 给了就只处理
/// 这些作者的修订（含移动区间），缺省处理全部。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxRevisionFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authors: Option<Vec<String>>,
}

/// 新建批注（`docx_add_comment`）：锚在段落 `[start, end)` 上，偏移是该段最终版 `text` 的 UTF-16 偏移
/// （与 inspect 的 `comment.anchor.*.offset` 同口径），缺省为整段；`text` 里的 `\n` 分段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxAddCommentOp {
    pub paragraph_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<i32>,
    pub text: String,
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initials: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// 回复批注（`docx_reply_comment`）：回复一律挂在线程根批注下（Word 的线程只有两层）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxReplyCommentOp {
    pub parent_id: String,
    pub text: String,
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initials: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

/// 改批注正文（`docx_update_comment`）：作者、日期、回复关系与已解决状态不变。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxUpdateCommentOp {
    pub comment_id: String,
    pub text: String,
}

/// 标记已解决 / 重新打开（`docx_set_comment_done`，写 `w15:done`）：只改这条批注自己。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxSetCommentDoneOp {
    pub comment_id: String,
    pub done: bool,
}

/// 删除批注（`docx_delete_comment`）：连同全部回复、扩展部件条目与正文锚点一起删。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxDeleteCommentOp {
    pub comment_id: String,
}

/// 跨段替换的一端：正文顶层段落 id（`p<n>`，inspect 同口径）+ 段内最终版 `text` 的 UTF-16 偏移。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxRangePoint {
    pub paragraph_id: String,
    pub offset: u32,
}

/// 跨段替换（`docx_replace_range`）：把 `start`…`end` 之间的内容换成 `paragraphs`（每项一段纯文本，
/// 空数组 = 只删除）。首尾两段合并，合并后用末段的段落格式。`tracked` 给了就写成修订（区间里有表格、
/// 分节符、浮动对象时拒绝），缺省直接改（区间里有修订或批注锚点时拒绝），都是 `OFFICE_OP_INVALID`；
/// 文档开了强制编辑保护时 `OFFICE_DOC_PROTECTED`（保护类型是修订且本次写成修订时放行）。
/// 只给用户编辑器（`office_save_docx`）用，Agent 入口拒绝（`office_agent_policy.rs`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxReplaceRangeOp {
    pub start: DocxRangePoint,
    pub end: DocxRangePoint,
    pub paragraphs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracked: Option<DocxTrackedChange>,
}

#[cfg(test)]
#[path = "docx_review_ops_tests.rs"]
mod tests;
