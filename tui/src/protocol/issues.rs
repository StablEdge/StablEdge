//! 任务、问题表与派发白名单（支 7b）的方法名、推送与参数字段名：与宿主 `tui_bridge/protocol_issues.rs`
//! 逐字一致（参数和应答见那里）。能力串在 [`super::host_info`]，应答的字段名在 [`dto`]。列表包在
//! `{items: [..]}` 里；破坏性操作（停止、删除、允许执行、作废、白名单加入和移出）要带 `confirm: true`。

mod dto;

// 派发白名单只有团队版有（StablEdge Me 不编）。
#[cfg(not(feature = "me"))]
pub use dto::allowlist;
pub use dto::{detail, issue, question, status};

pub const ISSUES_LIST: &str = "issues.list";
pub const ISSUES_GET: &str = "issues.get";
pub const ISSUES_PROGRESS: &str = "issues.progress";
pub const ISSUES_CREATE: &str = "issues.create";
pub const ISSUES_REPLY: &str = "issues.reply";
pub const ISSUES_REVIEW: &str = "issues.review";
pub const ISSUES_STOP: &str = "issues.stop";
pub const ISSUES_ESCALATION_DECIDE: &str = "issues.escalation.decide";
pub const ISSUES_DELETE: &str = "issues.delete";
pub const ISSUES_RESTORE: &str = "issues.restore";
pub const ISSUES_SET_PRIVATE: &str = "issues.set_private";
pub const ISSUES_WRITEBACK_GET: &str = "issues.writeback.get";
pub const ISSUES_WRITEBACK_OPEN: &str = "issues.writeback.open";
pub const ISSUES_WRITEBACK_SEND: &str = "issues.writeback.send";
pub const ISSUES_WRITEBACK_SKIP: &str = "issues.writeback.skip";
pub const ISSUES_WRITEBACK_RETRY: &str = "issues.writeback.retry";
pub const ISSUES_DISPATCH_RECORDS: &str = "issues.dispatch_records";
pub const ISSUES_EXT_AUDIT_PENDING_COUNT: &str = "issues.ext_audit.pending_count";
pub const ISSUES_EXEC_CAP_GET: &str = "issues.exec_cap.get";
pub const ISSUES_EXEC_CAP_RELEASE: &str = "issues.exec_cap.release";
pub const ISSUES_EXEC_CAP_REVOKE: &str = "issues.exec_cap.revoke";
pub const ISSUES_EXEC_CAP_CLEAR: &str = "issues.exec_cap.clear";
pub const QUESTIONS_PENDING_ALL: &str = "questions.pending_all";
pub const QUESTIONS_ANSWER: &str = "questions.answer";
pub const QUESTIONS_VOID: &str = "questions.void";
// 派发白名单（`/allowlist`）只有团队版用；StablEdge Me 照留常量，不报未用。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const DISPATCH_ALLOWLIST_LIST: &str = "dispatch_allowlist.list";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const DISPATCH_ALLOWLIST_SET: &str = "dispatch_allowlist.set";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const DISPATCH_ALLOWLIST_REMOVE: &str = "dispatch_allowlist.remove";

/// 同事任务的操作归协作族（支 7a 的 `collab.*`），宿主报了 [`COLLAB_INBOX`] 才有；这里只是转引，
/// 常量本身在协作族的 `inbox::wire` 和能力清单 `host_info`。同事任务只有团队版有；本文件是
/// me-strip [registry] 登记点（`inbox/` 整个剥掉）。
#[cfg(not(feature = "me"))]
pub(crate) use super::host_info::COLLAB_INBOX;
#[cfg(not(feature = "me"))]
pub(crate) use crate::inbox::wire::methods::TASK_ACTION as COLLEAGUE_TASK_ACTION;

/// 版本对不上（别处先改了这个问题）：重拉再答。
pub const QUESTION_STATE_CONFLICT: &str = "QUESTION_STATE_CONFLICT";

/// 宿主推送（键为 `null` = 整体重拉）。
pub mod events {
    /// `{issue_id}`。
    pub const ISSUES_CHANGED: &str = "issues_changed";
    /// `{master_thread_id}`。
    pub const QUESTIONS_CHANGED: &str = "questions_changed";
    /// `{revision}`。
    pub const DISPATCH_ALLOWLIST_CHANGED: &str = "dispatch_allowlist_changed";
}

/// 参数里的字段名（同事任务操作是 camelCase，同协作族的入参）。
pub mod fields {
    pub const CONFIRM: &str = "confirm";
    pub const ID: &str = "id";
    pub const ISSUE_ID: &str = "issue_id";
    pub const OPEN_ONLY: &str = "open_only";
    pub const INPUT: &str = "input";
    pub const TEXT: &str = "text";
    pub const ACCEPT: &str = "accept";
    pub const REASON: &str = "reason";
    pub const APPROVE: &str = "approve";
    pub const IS_PRIVATE: &str = "is_private";
    pub const EFFECT_ID: &str = "effect_id";
    pub const BODY: &str = "body";
    pub const ANSWER_TEXT: &str = "answer_text";
    pub const ANSWER_OPTION: &str = "answer_option";
    pub const BASE_REVISION: &str = "base_revision";
    /// 派发白名单（`allowlist_panel`）、同事任务（`issues_panel::colleague`）：只有团队版有。
    #[cfg(not(feature = "me"))]
    pub const USER_UUID: &str = "user_uuid";
    #[cfg(not(feature = "me"))]
    pub const EXPIRES_AT: &str = "expires_at";
    #[cfg(not(feature = "me"))]
    pub const SHARE_UUID: &str = "shareUuid";
    #[cfg(not(feature = "me"))]
    pub const ACTION: &str = "action";
}
