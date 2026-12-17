//! 对话管理（方案 C N2）的线上常量：字面值逐字照抄宿主 `tui_bridge/protocol_threads_manage.rs`，
//! 两边各有一条单测钉住。四项能力宿主必须明确列出才算有（[`super::host_info::HostInfo::lists`]）：
//! 不报清单的老宿主没有这些方法。

/// 方法名。
pub mod methods {
    /// `{thread_id, title}` → `{id, title}`。
    pub const THREADS_RENAME: &str = "threads.rename";
    /// `{thread_id, confirm?}`：不带 `confirm: true` 时宿主回 [`super::codes::CONFIRM_REQUIRED`]。
    pub const THREADS_DELETE: &str = "threads.delete";
    /// `{thread_id, dir?}` → `{id, path}`。
    pub const THREADS_EXPORT: &str = "threads.export";
    /// `{thread_id, confirm?, worktree?}`：先判拒（[`super::codes::FORK_REFUSED`]），不带 `confirm: true` 时回
    /// [`super::codes::CONFIRM_REQUIRED`]；成了回 `{id, parent_id, title, workspace_uuid, worktree}`。
    pub const THREADS_FORK: &str = "threads.fork";
}

/// 能力串（`hello.host.capabilities`）。
pub mod capabilities {
    pub const RENAME: &str = "threads.rename";
    pub const DELETE: &str = "threads.delete";
    pub const EXPORT: &str = "threads.export";
    pub const FORK: &str = "threads.fork";
}

/// 用到的错误码。
pub mod codes {
    /// 删除、分叉没带 `confirm`：错误对象带 `thread: {id, title, msg_count, updated_at, busy}`，弹确认卡；
    /// 分叉另带 `fork: {worktree_available}`。复用宿主能力管理面的确认码。
    pub const CONFIRM_REQUIRED: &str = "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED";
    /// 导出文件没写成（`params.error` 是系统错误原文）。
    pub const EXPORT_FAILED: &str = "TUI_BRIDGE_EXPORT_FAILED";
    /// 这条对话现在不能分叉（`reason` 是原因名）：把宿主给的文案给用户看。
    pub const FORK_REFUSED: &str = "TUI_BRIDGE_FORK_REFUSED";
}

/// 删除、分叉参数里的确认开关，确认码附带的对话概要字段名。
pub const PARAM_CONFIRM: &str = "confirm";
pub const FIELD_THREAD: &str = "thread";
/// 分叉参数里的「在独立工作树中分叉」开关，确认码附带的分叉选项字段名。
pub const PARAM_WORKTREE: &str = "worktree";
pub const FIELD_FORK: &str = "fork";
