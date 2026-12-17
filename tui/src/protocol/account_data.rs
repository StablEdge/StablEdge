//! 纯终端数据找回与重置当前账号（方案 C 支5b，N16 / N17）的线上常量：字面值逐字照抄宿主
//! `tui_bridge/protocol_account_data.rs`。能力串在 [`super::host_info`]（`DATA_RECOVERY`、
//! `ACCOUNT_RESET_DATA`），宿主必须明确列出才算有（老宿主没有这些方法）。
//!
//! 应答和图形版同名命令的 IPC 同形，字段 camelCase（[`reply`]）；请求参数 snake_case（[`fields`]）。

/// 方法名。
pub mod methods {
    /// `{}` → `[RecoverySource]`。
    pub const RECOVERY_SCAN: &str = "data_recovery.scan";
    /// `{id, options?}` → `RecoverySession`（`id` 是来源的 `root`）。
    pub const RECOVERY_INSPECT: &str = "data_recovery.inspect";
    /// `{id, plan_hash}` → `RecoverySession`（`id` 是 `sessionId`）。
    pub const RECOVERY_APPROVE: &str = "data_recovery.approve";
    /// `{id, plan_hash, confirm: true}` → `RecoverySession`（失败可原样再调续跑）。
    pub const RECOVERY_APPLY: &str = "data_recovery.apply";
    /// `{}` → `{plan, confirm_phrase}`。
    pub const RESET_PREVIEW: &str = "account.reset_data.preview";
    /// `{plan_hash, confirm_phrase, confirm: true}` → `StorageResetReport`。
    pub const RESET_RUN: &str = "account.reset_data.run";
}

/// 请求参数名与 `account.reset_data.preview` 应答的外层字段。
pub mod fields {
    pub const ID: &str = "id";
    pub const OPTIONS: &str = "options";
    pub const PLAN_HASH: &str = "plan_hash";
    pub const CONFIRM_PHRASE: &str = "confirm_phrase";
    pub const CONFIRM: &str = "confirm";
    pub const PLAN: &str = "plan";
    /// `options` 的四项（同图形版 `RecoveryMergeOptions`），显示顺序固定。
    pub const OPTION_FIELDS: [&str; 4] = ["conversations", "skills", "tasks", "comprehensive"];
}

/// 应答里的字段（camelCase，同图形版）。
pub mod reply {
    // RecoverySource。
    pub const ROOT: &str = "root";
    pub const OWNER_USERNAME: &str = "ownerUsername";
    pub const BACKEND_USER_ID: &str = "backendUserId";
    pub const CONVERSATION_COUNT: &str = "conversationCount";
    pub const SKILL_COUNT: &str = "skillCount";
    pub const TASK_COUNT: &str = "taskCount";
    pub const SCHEMA_TOO_NEW: &str = "schemaTooNew";
    // RecoverySession。
    pub const SESSION_ID: &str = "sessionId";
    pub const PLAN_HASH: &str = "planHash";
    pub const STATE: &str = "state";
    pub const CHECKPOINTS: &str = "checkpoints";
    pub const DOMAIN: &str = "domain";
    pub const COUNTER: &str = "counter";
    pub const ERROR: &str = "error";
    /// 计数器的五项，显示顺序固定。
    pub const COUNTER_FIELDS: [&str; 5] =
        ["imported", "updated", "skipped", "conflicted", "failed"];
    // StorageResetPlan。
    pub const DELETE_DOMAINS: &str = "deleteDomains";
    pub const DOMAIN_ID: &str = "domainId";
    pub const LOCATION: &str = "location";
    pub const PRESENT: &str = "present";
    pub const PRESERVED_EXTERNAL: &str = "preservedExternal";
    pub const KEYRING_ITEMS_TO_CLEAR: &str = "keyringItemsToClear";
    // StorageResetReport。
    pub const DELETED_DOMAIN_IDS: &str = "deletedDomainIds";
    pub const KEYRING_ITEMS_CLEARED: &str = "keyringItemsCleared";
}

/// 取值。
pub mod values {
    /// `RecoverySession.state`：刚 inspect、还没批准。
    pub const STATE_INSPECT: &str = "inspect";
    /// `RecoverySession.state`：合并做完了。
    pub const STATE_COMPLETED: &str = "completed";
}

/// 服务层原样透传的错误码里客户端要分辨的几个。
pub mod codes {
    /// 来源或计划变了：重新 inspect。
    pub const RECOVERY_PLAN_STALE: &str = "DATA_RECOVERY_PLAN_STALE";
    /// 重置计划变了：重新预览。
    pub const RESET_PLAN_STALE: &str = "STORAGE_RESET_PLAN_STALE";
}
