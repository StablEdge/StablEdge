//! 对话管理（方案 C N2）的线上常量：方法名、桥自己的错误码（`docs/error-codes.md` §80）、能力串。
//! 由 `threads_manage.rs` 用 `#[path]` 挂成子模块 `names`，不经 `protocol.rs` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 删除、分叉的二次确认码复用能力管理面的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`protocol_manage.rs`）。

/// 方法名。
pub(super) mod methods {
    /// 对话改名（能力 `threads.rename`，写）：`{thread_id, title}`。标题去掉首尾空白后截到 60 字（同图形版侧栏），
    /// 回 `{id, title}`。对话不存在回 `TUI_BRIDGE_NOT_FOUND`。成功后推 `threads_changed {kind: "title"}`。
    pub const THREADS_RENAME: &str = "threads.rename";
    /// 删除对话（能力 `threads.delete`，写）：`{thread_id, confirm?}`。没带 `confirm: true` 什么都不做，回
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带 `thread: {id, title, msg_count, updated_at, busy}` 供确认卡显示；
    /// 带了才删：先停掉这条对话在跑的流（同图形版），再走图形版同一条删除流程，回 `{deleted, id, aborted}`
    /// （`aborted` 是停掉的流数）。成功后推 `threads_changed {kind: "deleted"}`。
    pub const THREADS_DELETE: &str = "threads.delete";
    /// 导出 Markdown（能力 `threads.export`）：`{thread_id, dir?}`。格式同图形版侧栏「导出为 Markdown」（凭据已脱敏、
    /// 附件只写文件名、在跑的半截回合不导出）。`dir` 要是已存在的绝对路径；不给时依次用对话所在项目的目录、项目主目录、
    /// 用户主目录。文件名 `<标题>-<yyyyMMdd>.md`，重名时加 `-2`、`-3`。回 `{id, path}`。
    pub const THREADS_EXPORT: &str = "threads.export";
    /// 分叉对话（能力 `threads.fork`，写）：`{thread_id, confirm?, worktree?}`。同图形版侧栏「分叉」：从最后一个已结束的
    /// Agent 回答分叉整条对话（在跑的那一轮不算），新对话沿用原标题、文件访问范围、桌面安全档与模型。先判拒（渠道对话、
    /// 任务模式、没有已结束的回答、范围里有进行中的 Complex 任务等，回 [`super::codes::FORK_REFUSED`]）；没带 `confirm: true`
    /// 什么都不做，回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带 `thread: {id, title, msg_count, updated_at, busy}` 与
    /// `fork: {worktree_available}`（只有项目对话能在独立工作树里分叉）；带了才分叉，`worktree: true` 在独立 git 工作树里继续，
    /// 回 `{id, parent_id, title, workspace_uuid, worktree}`。成功后推 `threads_changed {kind: "created"}`。
    pub const THREADS_FORK: &str = "threads.fork";
}

/// 桥自己的错误码（§80）；存储层的错误照搬它们自己的 code。
pub(super) mod codes {
    /// 导出的 Markdown 没能写进文件（目录不可写、磁盘满等），`params.error` 是系统错误原文。
    /// 处理：提示用户换个目录（`/export <序号> <目录>`）再试。
    pub const EXPORT_FAILED: &str = "TUI_BRIDGE_EXPORT_FAILED";
    /// 这条对话现在不能分叉（规则同图形版），或新对话的文件访问范围没设上、已撤销；`reason` 是原因名
    /// （`channel` / `task` / `streaming` / `activePlan` / `noAnchor` / `worktreeNeedsProject` / `scopeInheritFailed`）。
    /// 处理：把 `message` 给用户看；`streaming` / `activePlan` 等那一轮或任务结束后再试，其余不要原样重试。
    pub const FORK_REFUSED: &str = "TUI_BRIDGE_FORK_REFUSED";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/rename`、`/delete`、`/export`、`/fork`。
pub(super) const CAPABILITIES: [&str; 4] = [
    "threads.rename",
    "threads.delete",
    "threads.export",
    "threads.fork",
];
