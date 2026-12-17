//! 任务历史条目的种类（`issue_history.kind`）。从 `constants.rs` 拆出，`constants::history_kind` 重导出。

pub const CREATED: &str = "created";
pub const DISPATCHED: &str = "dispatched";
pub const STATUS: &str = "status";
pub const NOTE: &str = "note";
pub const QUESTION: &str = "question";
pub const ANSWER: &str = "answer";
pub const SUPPLEMENT: &str = "supplement";
pub const SUBMITTED: &str = "submitted";
pub const REVIEW_ACCEPTED: &str = "review_accepted";
pub const REVIEW_REJECTED: &str = "review_rejected";
pub const ESCALATION: &str = "escalation";
pub const ESCALATION_APPROVED: &str = "escalation_approved";
pub const ESCALATION_DENIED: &str = "escalation_denied";
pub const STOPPED: &str = "stopped";
pub const ENDED: &str = "ended";
pub const RESUMED: &str = "resumed";
pub const HOST_RESTARTED: &str = "host_restarted";
pub const THREAD_DELETED: &str = "thread_deleted";
pub const POLICY_CHANGED: &str = "policy_changed";
/// 合并或提交回报时自动写入的关联（分支、提交）。
pub const LINKED: &str = "linked";
/// 外部平台（飞书项目）已映射工作项上新增的评论，只读回流，不镜像回外部。
pub const EXTERNAL_COMMENT: &str = "external_comment";
/// 外部平台（飞书项目）改了标题 / 描述、本机没改，已按外部更新本机；正文只写字段名。
pub const EXTERNAL_EDITED: &str = "external_edited";
/// 外部平台改了标题 / 描述、本机同一字段也改了，以本机为准覆盖外部；正文只写字段名。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const EXTERNAL_OVERRIDDEN: &str = "external_overridden";
/// 回写来源（Q175-D4）：已发出（正文为回写内容，会镜像成评论）/ 本人选择不回写。
pub const WRITEBACK_SENT: &str = "writeback_sent";
pub const WRITEBACK_SKIPPED: &str = "writeback_skipped";
pub const TODO_DELETED: &str = "todo_deleted"; // 本机删除（Q261），恢复见下一条
pub const TODO_RESTORED: &str = "todo_restored";
/// UB 上这条已在别处删除、不能恢复，且不是本人来源（不重建）；前端提示「已在其他设备删除，无法恢复」。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const TODO_REMOTE_GONE: &str = "todo_remote_gone";
/// 本人开始做 / 停下（Q322）：只记真改了的那一次，重复点不再记。
pub const SELF_STARTED: &str = "self_started";
pub const SELF_STOPPED: &str = "self_stopped";
/// 已接受的外部审批在平台上有了结果（0.4.7 P6）：正文只写结果（同意 / 拒绝 / 已被他人处理），
/// 不写拒绝理由；本机任务不因此关闭。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const EXT_DECIDED: &str = "ext_decided";
