//! 准入决定的记账口径：历史与授权依据里的准入路径、规则名、发起人编码，以及审计里准入决定的种类与原因。
//!
//! 从 [`super::constants`] 拆出（那边按原名 re-export，调用方不用改）。

/// 历史与授权依据里的准入路径、规则名与发起人。
pub const BASIS_PATH_INTAKE: &str = "external_intake";
pub const BASIS_RULE_USER_ACCEPT: &str = "intake_user_accept";
pub const BASIS_RULE_AUTO_ACCEPT: &str = "intake_auto_accept";
pub const DECIDED_BY_SELF: &str = "self";
pub const DECIDED_BY_AUTO: &str = "auto";
/// 宿主作废（0.4.7 P5，`host_void`）：内容变了被新行取代、平台侧已结束。本人不能手动恢复。
pub const DECIDED_BY_HOST: &str = "host";
/// 「收起的条目」（0.4.7 P8 H4，`issue_intake_voided_list`）：只取近 7 天、最多 200 条。
pub const VOIDED_WINDOW_MS: i64 = 7 * 24 * 60 * 60 * 1000;
pub const VOIDED_LIST_MAX: i64 = 200;
/// 授权里外部发起人的编码：`source:<来源>/<发起人>`。
pub const SOURCE_ACTOR_SEPARATOR: &str = "/";

/// 审计（复用 41-2 的 `issue_audit`）里准入决定的种类；`issue_id` 列存待接入记录 id。
pub const AUDIT_KIND_INTAKE: &str = "intake_decision";
pub const AUDIT_REASON_ACCEPTED: &str = "accepted";
pub const AUDIT_REASON_AUTO_ACCEPTED: &str = "auto_accepted";
pub const AUDIT_REASON_REJECTED: &str = "rejected";
