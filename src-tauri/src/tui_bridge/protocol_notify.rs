//! 系统通知与通知中心的桥协议常量（`protocol.rs` 经 `protocol::notify` 再导出）。
//!
//! 宿主在 `hello.host.capabilities` 里声明：`notify.terminal`（纯终端宿主推 [`events::NOTIFY`] /
//! [`events::NOTIFY_RETRACT`]）、`notifications.center`（[`methods`] 里的 `notifications.*` 与
//! [`events::NOTIFICATIONS_CHANGED`]）、`notifications.content_audit`（Q-314：`notifications.context` /
//! `notifications.act`、`auth.content_audit.ack`、`auth.status.content_audit` 与 [`codes`]）。没列的客户端当不支持。

/// 方法名。
// 消息中心本体在登记点 team_notify，StablEdge Me 不编译（D12b）；协议文档仍从这里生成。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod methods {
    /// 通知中心快照（同图形版通知中心，进程内、不访问服务器）：回 `{available, revision, unread_count, pending_action_count, items}`。
    pub const NOTIFICATIONS_LIST: &str = "notifications.list";
    /// 标记已读或忽略：`{ids, op}`，`op` 取 `read` / `dismiss`（其它回 `TUI_BRIDGE_BAD_REQUEST`）；回更新后的快照（同 `notifications.list`）。需已登录。
    pub const NOTIFICATIONS_MARK: &str = "notifications.mark";
    /// 全部已读：`{before_revision}`（取当前列表里最大的 `revision`）；回更新后的快照。需已登录。
    pub const NOTIFICATIONS_READ_ALL: &str = "notifications.read_all";
    /// 关键词命中提醒的详情（Q-314，`kind = content_audit.hit`）：`{id}`；回服务器的详情原样（命中词、前后片段、来源等，已打码；宿主不缓存、不改写）。需已登录、企业身份。失败码 `TUI_BRIDGE_NOTICE_*`，不在企业身份、限流复用 `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` / `TUI_BRIDGE_COLLAB_RATE_LIMITED`。
    pub const NOTIFICATIONS_CONTEXT: &str = "notifications.context";
    /// 处置一条命中提醒：`{id, action, note?, idempotency_key?}`，`action` 取 `resolve`（已处理）/ `ignore`（忽略），`note` 去掉首尾空白后不超过 500 字，`idempotency_key` 不超过 64 字符、不给时宿主生成（重试要复用同一个就自己给）；取值不对回 `TUI_BRIDGE_BAD_REQUEST`。回更新后的快照（同 `notifications.list`）。需已登录、企业身份。
    pub const NOTIFICATIONS_ACT: &str = "notifications.act";
    /// 员工确认已看到内容合规检测的说明（Q-314）：无参数；宿主记下这次开启，回更新后的 `auth.status` 并推一次 `auth_changed`（图形版同时收起说明）。企业没开启时什么都不写，照样回 `auth.status`。需已登录。
    pub const AUTH_CONTENT_AUDIT_ACK: &str = "auth.content_audit.ack";
}

/// 通知中心处置的错误码（Q-314；图形版命令同名去掉 `TUI_BRIDGE_` 前缀）。不在企业身份、限流复用
/// `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` / `TUI_BRIDGE_COLLAB_RATE_LIMITED`。
#[cfg_attr(feature = "me", allow(dead_code))]
pub mod codes {
    /// 没有查看 / 处置权限，或这名员工不在你的管理范围内。
    pub const NOTICE_FORBIDDEN: &str = "TUI_BRIDGE_NOTICE_FORBIDDEN";
    /// 你不是这条通知的收件人，或通知已清理。
    pub const NOTICE_GONE: &str = "TUI_BRIDGE_NOTICE_GONE";
    /// 已被他人处理：错误对象带 `resolution: {result: "resolved"|"ignored", by_user_uuid?, by_name?, at?, reason?}`（同一份也在 `details.resolution`）；宿主已就地刷新通知快照。
    pub const NOTICE_CONFLICT: &str = "TUI_BRIDGE_NOTICE_CONFLICT";
}

/// 推送事件名。
pub mod events {
    /// 纯终端宿主发了一条提醒（待审批、提问、一轮结束 / 失败、新待办、渠道待批准与来信、企业通知待处理）：`{title, body, title_key, body_key, params, category, topic, quiet, silent, count, thread_id?, tag, os_delivered}`，广播。`category` 取 `action_required` / `info`；`topic`（1.9.0 起）取 `conversation` / `action` / `todo` / `message` / `task`，客户端据此数件数；`count`（1.9.0 起）是这一条新增的件数（增量，至少 1，不受隐私改写影响），客户端按 `topic` 累加到状态栏，同组 60 秒内的后续条目照样推（带 `quiet`），不会漏件；`thread_id`（1.9.0 起）在目标是对话时带；`quiet`（1.9.0 起）为 `true` 时宿主按设置判了静默（同组节流、横幅上限、免打扰），客户端只更新状态、不响铃不弹横幅；`silent`（1.9.0 起）为 `true` 时不响铃（`quiet` 或提示音关了）；`os_delivered` 为 `false` 时系统通知没弹出来（SSH、无桌面会话、macOS），由客户端响铃或显示横幅。用户在设置里关掉的通知宿主不推，只有 `todo` / `message` 例外：总开关、主题开关关了或免打扰时照样推一条只计数的（`quiet`、`silent`、`os_delivered` 都为 `true`），客户端只累加件数（相当于图形版的应用内角标）；正文和参数已按 `notify.preview` 改写过。
    pub const NOTIFY: &str = "notify";
    /// 撤回一条提醒（卡片已答完或随轮次作废）：`{tag}`，广播；客户端收起同 `tag` 的横幅。
    pub const NOTIFY_RETRACT: &str = "notify_retract";
    /// 通知中心有变化（拉到新通知、标记、全部已读）：`{revision, unread_count, pending_action_count}`，广播；客户端要列表时再 `notifications.list`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const NOTIFICATIONS_CHANGED: &str = "notifications_changed";
}
