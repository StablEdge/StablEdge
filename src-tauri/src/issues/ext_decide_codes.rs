//! 外部审批同意 / 拒绝（0.4.7 P6，`issues::platform::ext_decide*`）的错误码；由 [`super::codes`]
//! 重导出，引用路径照旧是 `crate::issues::codes::*`。登记见 `docs/error-codes.md` §65。

/// 同一条审批（同一版内容）的同一个决定正在执行（另一处刚点、还没回结果）：等一会儿再看，不要重复点。
pub const ISSUE_EXT_DECISION_IN_PROGRESS: &str = "ISSUE_EXT_DECISION_IN_PROGRESS";
/// 这条审批已经有另一个决定（正在执行或已生效）：一条审批只允许一个决定，不能先同意再拒绝。
pub const ISSUE_EXT_DECISION_CONFLICT: &str = "ISSUE_EXT_DECISION_CONFLICT";
/// 平台不允许经接口处理这条审批（`decidable=false`）：只能去平台处理。
pub const ISSUE_EXT_NOT_DECIDABLE: &str = "ISSUE_EXT_NOT_DECIDABLE";
/// 本机对话开着安全确认：无确认路由不执行，必须出确认卡由本人点（sidecar 据此改走卡片）。
pub const ISSUE_EXT_DECIDE_CARD_REQUIRED: &str = "ISSUE_EXT_DECIDE_CARD_REQUIRED";
/// 没有在场的本人能确认（外部会话、远程渠道、远端控制、权限档不允许写的无人值守）：拒绝，不出卡、不执行。
/// 与 sidecar 同名码同值（`issue_inbox_constants.ISSUE_ACTION_NEEDS_CONFIRMATION`）。
pub const ISSUE_ACTION_NEEDS_CONFIRMATION: &str = "ISSUE_ACTION_NEEDS_CONFIRMATION";
