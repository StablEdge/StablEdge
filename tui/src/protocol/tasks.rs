//! 任务中心的方法名与字段名：和宿主 `tui_bridge/protocol_task.rs` 逐字一致（参数和应答见那里的文档）。
//! 能力串在 [`super::host_info::TASK_RUN_HEADLESS`]。
//!
//! 任务定义与运行记录是宿主原样透传的存储格式（camelCase，见 [`record`]）；外层字段是 snake_case。
//! 宿主推的 `task.run_changed` / `task.node_progress` / `task.notify` 这里还不收（面板按 F5 或操作后重拉）。

pub const TASK_LIST: &str = "task.list";
pub const TASK_RUN: &str = "task.run";
pub const TASK_CANCEL: &str = "task.cancel";
pub const TASK_RUNS: &str = "task.runs";
pub const TASK_RUN_DETAIL: &str = "task.run_detail";

/// 参数与应答的外层字段。
pub mod fields {
    pub const TASK_ID: &str = "task_id";
    pub const RUN_ID: &str = "run_id";
    pub const TASKS: &str = "tasks";
    pub const RUNS: &str = "runs";
    pub const RUN: &str = "run";
    pub const ACTIVE: &str = "active";
    pub const STARTED_AT: &str = "started_at";
    /// `task.run` 应答：图形版开着窗口时这次运行交给了谁（取值见 [`super::delegated`]）。
    pub const DELEGATED: &str = "delegated";
}

/// `task.run` 应答里 `delegated` 的取值。
pub mod delegated {
    /// 交给图形版窗口（前端图引擎）跑：`wait` 不生效，结果照常进 `task.runs`。
    pub const WINDOW: &str = "window";
}

/// 存储格式里的字段（camelCase，同图形版任务中心）。
pub mod record {
    pub const ID: &str = "id";
    pub const NAME: &str = "name";
    pub const ENABLED: &str = "enabled";
    pub const NEXT_DUE_AT: &str = "nextDueAt";
    pub const RUN_ID: &str = "runId";
    pub const STATUS: &str = "status";
    pub const TRIGGER: &str = "trigger";
    pub const STARTED_AT: &str = "startedAt";
    pub const DURATION_MS: &str = "durationMs";
    pub const SUMMARY: &str = "summary";
    pub const NODE_RUNS: &str = "nodeRuns";
    pub const NODE_ID: &str = "nodeId";
    pub const NODE_TYPE: &str = "type";
    pub const LOGS: &str = "logs";
    pub const TIMESTAMP: &str = "timestamp";
    pub const LEVEL: &str = "level";
    pub const MESSAGE: &str = "message";
}
