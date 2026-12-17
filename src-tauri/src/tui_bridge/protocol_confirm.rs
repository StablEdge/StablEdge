//! 确认卡宿主执行（方案 C t1f）的桥常量：方法名、错误码、能力串。经 `protocol::confirm` 引用。
//!
//! sidecar 派任务给同事、处理同事任务 / 外部审批、转发给同事时发的提问卡（`input_kind` 为
//! `task_dispatch_confirm` / `task_action_confirm` / `share_confirm`），图形版由前端在本人点「确认」后执行；
//! 终端里由宿主执行（`crate::confirm_cards`）。客户端看到 `hello.host.capabilities` 里有对应卡类的能力串时，
//! 对这类卡不再用 `turn.answer` 作答，改走下面两个方法；没有（旧宿主）时照旧提示到图形版确认。
//! 转发卡发不出去（内容超限、来源缺失、UB 失败、不在企业上下文、没实名、被限流）时宿主不作答，卡回到
//! 可确认；后三种的码在 `protocol_collab.rs`（`TUI_BRIDGE_COLLAB_*`）。

/// 方法名。
pub(super) mod methods {
    /// 看卡：`{question_id, sub_id?, edits?}` → `{question_id, sub_id, kind, state, marker, card}`；`kind` 为 `task_dispatch` / `task_action` / `share`，`state` 为 `open` / `in_flight` / `resolved`（`resolved` 时 `marker` 是作过的答），`card` 是宿主规整并补全后的题面：派发卡带 `unresolved`（还缺 `user_uuid` 的同事名）、`matches`（这些名字在同事目录里的匹配）与 `directory_unavailable`；转发卡带收件人匹配、默认全遮盖的预览 `preview_messages`、命中项 `hits`、`bytes` / `max_bytes`、勾选候选 `selectable`、`unavailable` / `unavailable_reason`（`not_enterprise` / `real_name` / `rate_limited` / `directory`）。`edits` 与 `question.confirm` 同形，带上就按改后的内容算预览与字节数。只认本连接这一轮登记过的卡。
    pub const QUESTION_CONFIRM_PREPARE: &str = "question.confirm.prepare";
    /// 确认或取消：`{question_id, sub_id?, decision, edits?}`，`decision` 为 `confirm` / `cancel`，`edits` 是本人改的字段（派发卡：`title` / `description` / `acceptance` / `due_at` / `priority` / `colleagues`；任务操作卡：`message`；转发卡：`recipients: [{user_uuid, name}]` / `keep_ids` / `selected_keys` / `message` / `note` / `summary_text` / `reply_mode`）。宿主核对账号、执行、作答，一张卡只执行一次 → `{marker, receipt, submitted: true, accepted, metadata_saved}`（`metadata_saved` 只有转发卡有：转发记录有没有写回发起对话，其余卡为 `null`）。
    pub const QUESTION_CONFIRM: &str = "question.confirm";
}

/// `hello.host.capabilities` 里的能力串，以后只增不改：`question.confirm` 表示宿主有这两个方法，
/// 其余按卡类声明（只列宿主能执行的卡类）。
pub(super) const CAPABILITIES: [&str; 4] = [
    "question.confirm",
    "question.confirm.task_dispatch",
    "question.confirm.task_action",
    "question.confirm.share",
];

/// 错误码。
pub(super) mod codes {
    /// 本连接没登记这张卡：不是本连接发起的轮次、轮次已结束、被挤出登记表，或 `question_id` / `sub_id` 不对。
    /// 处理：收起这张卡，提示它已失效；不要重试。
    pub const NOT_FOUND: &str = "TUI_BRIDGE_CONFIRM_NOT_FOUND";
    /// 卡里的动作宿主不会执行（如没见过的 `action`）。
    /// 处理：提示这张卡要在图形版里确认，卡留着不动。
    pub const UNSUPPORTED_KIND: &str = "TUI_BRIDGE_CONFIRM_UNSUPPORTED_KIND";
    /// 这张卡正在执行（另一次 `question.confirm` 还没回）。
    /// 处理：保持「执行中」，等先发的那次应答；不要重发。
    pub const BUSY: &str = "TUI_BRIDGE_CONFIRM_BUSY";
    /// 这张卡已经确认或取消过；`error` 另带 `marker`（作过的答）。
    /// 处理：按 `marker` 把卡收成已完成，不要重发。
    pub const ALREADY_RESOLVED: &str = "TUI_BRIDGE_CONFIRM_ALREADY_RESOLVED";
    /// 手机上正在确认这张派发卡，宿主没有执行。
    /// 处理：提示手机正在处理，卡保持可确认；稍后用户可以再点确认。
    pub const BUSY_PHONE: &str = "TUI_BRIDGE_CONFIRM_BUSY_PHONE";
    /// 题面或 `edits` 里的字段不合法（标题空、没有同事、退回没写原因、类型不对等）；`error` 另带 `field`。
    /// 处理：定位到 `field` 让用户改，改好再发 `question.confirm`。
    pub const FIELDS_INVALID: &str = "TUI_BRIDGE_CONFIRM_FIELDS_INVALID";
    /// 卡到达后切换过账号（或当时没登录），宿主没有执行。
    /// 处理：收起这张卡，提示账号已变、没有执行；不要重试。
    pub const SCOPE_CHANGED: &str = "TUI_BRIDGE_CONFIRM_SCOPE_CHANGED";
    /// 有同事只有名字、没有 `user_uuid`；`error` 另带 `unresolved`（这些名字）。
    /// 处理：让用户在 `edits.colleagues` 里补齐 `user_uuid`（或去掉这些人）后重发。
    pub const RECIPIENTS_UNRESOLVED: &str = "TUI_BRIDGE_CONFIRM_RECIPIENTS_UNRESOLVED";
    /// 已执行（或已取消），但 sidecar 没收下作答（这一轮已结束、提问已超时）；`error` 另带 `marker`、`receipt`、`detail`。
    /// 处理：收起这张卡，把 `receipt` 给用户看（事情已经做了）；不要重试。
    pub const ANSWER_LATE: &str = "TUI_BRIDGE_CONFIRM_ANSWER_LATE";
    /// 转发卡打码后的正文超过上限，宿主没有发送、没有作答；`error` 另带 `bytes`、`max_bytes`。
    /// 处理：卡留着可确认，让用户缩小范围、少选几段或改用摘要后重发。
    pub const SHARE_TOO_LARGE: &str = "TUI_BRIDGE_CONFIRM_SHARE_TOO_LARGE";
    /// 转发卡指向的对话读不到（已删、还没落盘），或里面没有能转的内容；`error` 另带 `thread_id`。
    /// 处理：只能取消这张卡（`decision: cancel`，作答 `share_cancelled`）。
    pub const SHARE_SOURCE_MISSING: &str = "TUI_BRIDGE_CONFIRM_SHARE_SOURCE_MISSING";
    /// 发给 UB 失败或全部收件人被拒收，宿主没有作答；`error` 另带 `detail`（服务层码，全部被拒为 `rejected`）、`retryable`。
    /// 处理：卡留着可确认；`retryable` 为真时可以重试（同一个幂等键，不会重复发）。
    pub const SHARE_SEND_FAILED: &str = "TUI_BRIDGE_CONFIRM_SHARE_SEND_FAILED";
}
