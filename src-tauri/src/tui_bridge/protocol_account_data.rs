//! 纯终端数据找回与重置当前账号（方案 C 支5b，N16 / N17）的线上常量：方法名、能力串、参数名。
//! 经 `protocol::account_data` 再导出；分派在 `tui_bridge/data_recovery.rs` 与
//! `tui_bridge/reset_data.rs`。没有桥自己的新错误码：服务层的 `DATA_RECOVERY_*` /
//! `STORAGE_RESET_*` 原样透传，破坏性操作没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，
//! 图形版收到 `account.reset_data.*` 回 `TUI_BRIDGE_UNSUPPORTED`。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。应答和图形版同名命令的 IPC 同形
//! （字段 camelCase）。

/// 方法名。
pub(super) mod methods {
    /// 本机属于当前账号、但不是当前账号目录的旧数据目录（能力 `data.recovery`）：`{}` → `[RecoverySource]`（同图形版 `data_recovery_scan`）。只返回本人目录。
    pub const RECOVERY_SCAN: &str = "data_recovery.scan";
    /// 检查一个旧目录、生成未批准的找回计划（写入找回日志）：`{id, options?}` → `RecoverySession`。`id` 是 `data_recovery.scan` 结果里的 `root`；`options` 是 `{conversations, skills, tasks, comprehensive}`，不给时四项全开（同图形版默认）。
    pub const RECOVERY_INSPECT: &str = "data_recovery.inspect";
    /// 批准计划：`{id, plan_hash}` → `RecoverySession`。`id` 是 `sessionId`，`plan_hash` 是 inspect 回的 `planHash`；来源或计划变了回 `DATA_RECOVERY_PLAN_STALE`，重新 inspect。
    pub const RECOVERY_APPROVE: &str = "data_recovery.approve";
    /// 执行（或续跑）已批准的计划，把旧目录的数据合并进当前账号（写）：`{id, plan_hash, confirm: true}` → `RecoverySession`（`state` 为 `completed`）。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；收尾失败回可重试的 `DATA_RECOVERY_SESSION_FAILED`，原样再调一次续跑。
    pub const RECOVERY_APPLY: &str = "data_recovery.apply";
    /// 重置当前账号数据的预览（能力 `account.reset_data`，只有纯终端宿主）：`{}` → `{plan: StorageResetPlan, confirm_phrase}`。`confirm_phrase` 是要用户照着输入的当前账号名（取不到账号名时是固定短语）。
    pub const RESET_PREVIEW: &str = "account.reset_data.preview";
    /// 执行重置（写，不可撤销）：`{plan_hash, confirm_phrase, confirm: true}` → `StorageResetReport`。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；`confirm_phrase` 与预览给的不一致回 `STORAGE_RESET_CONFIRM_REJECTED`；计划变了回 `STORAGE_RESET_PLAN_STALE`。成功后宿主停在维护状态，客户端提示用户重启宿主。
    pub const RESET_RUN: &str = "account.reset_data.run";
}

/// `hello.host.capabilities` 里追加的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致，只增不改）。
pub(super) mod capabilities {
    /// `data_recovery.*`：两种宿主都列。
    pub const DATA_RECOVERY: &str = "data.recovery";
    /// `account.reset_data.*`：只有纯终端宿主列（图形版在设置页里重置）。
    pub const RESET_DATA: &str = "account.reset_data";
}

/// 参数名与应答字段名。
pub(super) mod fields {
    pub const ID: &str = "id";
    pub const OPTIONS: &str = "options";
    pub const PLAN_HASH: &str = "plan_hash";
    pub const CONFIRM_PHRASE: &str = "confirm_phrase";
    pub const PLAN: &str = "plan";
}
