//! 确认卡由宿主执行（方案 C t1f）的线上常量，与宿主 `src-tauri/src/tui_bridge/protocol_confirm.rs`
//! 对齐；改名两边一起改。宿主列了 `question.confirm` 和卡类能力串（见 [`super::host_info`]）才调。

/// 方法名。
pub mod methods {
    /// 看卡：`{question_id, sub_id?, edits?}` → `{question_id, sub_id, kind, state, marker, card}`；
    /// 转发卡带上 `edits` 就按改后的内容算预览与字节数。
    pub const QUESTION_CONFIRM_PREPARE: &str = "question.confirm.prepare";
    /// 确认或取消：`{question_id, sub_id?, decision, edits?}` → `{marker, receipt, submitted, accepted}`。
    pub const QUESTION_CONFIRM: &str = "question.confirm";
}

/// 错误码（`docs/error-codes.md` §77）；附带字段摊平在错误对象上（[`fields`]）。
pub mod codes {
    pub const NOT_FOUND: &str = "TUI_BRIDGE_CONFIRM_NOT_FOUND";
    pub const UNSUPPORTED_KIND: &str = "TUI_BRIDGE_CONFIRM_UNSUPPORTED_KIND";
    pub const BUSY: &str = "TUI_BRIDGE_CONFIRM_BUSY";
    /// 带 `marker`。
    pub const ALREADY_RESOLVED: &str = "TUI_BRIDGE_CONFIRM_ALREADY_RESOLVED";
    pub const BUSY_PHONE: &str = "TUI_BRIDGE_CONFIRM_BUSY_PHONE";
    /// 带 `field`。
    pub const FIELDS_INVALID: &str = "TUI_BRIDGE_CONFIRM_FIELDS_INVALID";
    pub const SCOPE_CHANGED: &str = "TUI_BRIDGE_CONFIRM_SCOPE_CHANGED";
    /// 带 `unresolved`（名字数组）。
    pub const RECIPIENTS_UNRESOLVED: &str = "TUI_BRIDGE_CONFIRM_RECIPIENTS_UNRESOLVED";
    /// 带 `marker`、`receipt`、`detail`。
    pub const ANSWER_LATE: &str = "TUI_BRIDGE_CONFIRM_ANSWER_LATE";
    /// 转发卡（§89）：带 `bytes`、`max_bytes`。转发卡只有团队版有（`confirm_cards::share*`）。
    #[cfg(not(feature = "me"))]
    pub const SHARE_TOO_LARGE: &str = "TUI_BRIDGE_CONFIRM_SHARE_TOO_LARGE";
    /// 带 `thread_id`；只能取消。
    #[cfg(not(feature = "me"))]
    pub const SHARE_SOURCE_MISSING: &str = "TUI_BRIDGE_CONFIRM_SHARE_SOURCE_MISSING";
    /// 带 `detail`、`retryable`。
    #[cfg(not(feature = "me"))]
    pub const SHARE_SEND_FAILED: &str = "TUI_BRIDGE_CONFIRM_SHARE_SEND_FAILED";
}

/// 字段名和取值。
pub mod fields {
    pub const DECISION_CONFIRM: &str = "confirm";
    pub const DECISION_CANCEL: &str = "cancel";
    pub const MARKER: &str = "marker";
    pub const RECEIPT: &str = "receipt";
    pub const FIELD: &str = "field";
    pub const UNRESOLVED: &str = "unresolved";
    /// `prepare` 应答的 `kind`（也是能力串 `question.confirm.<kind>` 的后缀）。
    pub const KIND_TASK_DISPATCH: &str = "task_dispatch";
    pub const KIND_TASK_ACTION: &str = "task_action";
    #[cfg(not(feature = "me"))]
    pub const KIND_SHARE: &str = "share";
    /// 转发卡错误里的字节数与上限（只有团队版有转发卡）。
    #[cfg(not(feature = "me"))]
    pub const BYTES: &str = "bytes";
    #[cfg(not(feature = "me"))]
    pub const MAX_BYTES: &str = "max_bytes";
    /// `prepare` 应答的 `state`。
    pub const STATE_RESOLVED: &str = "resolved";
    pub const STATE_IN_FLIGHT: &str = "in_flight";
    /// 执行失败也是正常应答：回执开头是错误码。
    pub const MARKER_ACTION_FAILED: &str = "task_action_failed";
    /// 本人取消的几种作答。
    pub const CANCELLED_MARKERS: [&str; 3] = [
        "task_dispatch_cancelled",
        "task_action_cancelled",
        "share_cancelled",
    ];
}
