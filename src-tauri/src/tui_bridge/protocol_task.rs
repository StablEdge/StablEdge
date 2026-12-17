//! 任务中心的桥协议常量：方法名、推送事件名、`hello.host.capabilities` 里追加的能力串、字段名。
//! 方法实现在 `task_methods.rs`，推送在 `task_events.rs`；引擎在 `crate::task_engine`，存储在
//! `commands::task_storage`。
//!
//! 任务定义与运行记录原样透传（键是 camelCase，和窗口里的任务中心同一份）；桥自己的外层字段是 snake_case。

/// 方法名。
pub mod methods {
    /// 任务列表：`{}` → `{tasks: [{id, name, enabled, schedule, updatedAt, nextDueAt}], active: [{run_id, task_id, trigger, started_at}]}`；`active` 是宿主任务引擎在本进程里正在跑的运行。
    pub const TASK_LIST: &str = "task.list";
    /// 一个任务的定义（迁移口径同窗口的 `task_get`）：`{task_id}` → `{task}`。
    pub const TASK_GET: &str = "task.get";
    /// 用宿主任务引擎立即跑一次（触发方式 `manual`）：`{task_id, wait?, start_inputs?}` → `{task_id, run_id}`；`wait` 为真时等跑完回 `{run}`（终态记录）。进度推 `task.run_changed` / `task.node_progress`。图形版开着窗口时转交窗口跑，回 `{task_id, run_id, delegated: "window"}`（`wait` 不生效，结果看 `task.run_changed`），窗口没接到回 `TASK_ENGINE_BUSY`、`reason` 为 `window_open`；预检不过回 `TASK_ENGINE_NODE_UNSUPPORTED` / `TASK_ENGINE_MODEL_REQUIRED`；同一任务已在跑回 `TASK_ENGINE_BUSY`。
    pub const TASK_RUN: &str = "task.run";
    /// 取消宿主任务引擎在本进程里正在跑的一次运行：`{run_id}` → `{cancelled: true}`；不在这里跑回 `TASK_ENGINE_RUN_NOT_FOUND`。
    pub const TASK_CANCEL: &str = "task.cancel";
    /// 一个任务的运行记录（新的在前）：`{task_id, limit?}` → `{runs: [{runId, taskId, trigger, status, startedAt, finishedAt, durationMs}], active}`；`limit` 缺省和上限都是 100。
    pub const TASK_RUNS: &str = "task.runs";
    /// 一次运行的完整记录（含节点记录与日志）：`{task_id, run_id}` → `{run}`；记录不存在回 `TASK_ENGINE_RUN_NOT_FOUND`。
    pub const TASK_RUN_DETAIL: &str = "task.run_detail";
}

/// 推送事件名。
pub mod events {
    /// 有运行记录落盘（任何触发方式，含窗口里跑的）：`{task_id, run_id, status, trigger}`，广播。
    pub const TASK_RUN_CHANGED: &str = "task.run_changed";
    /// `task.run` 起的运行里有节点变了状态：`{task_id, run_id, node_id, node_type, status, seq}`，广播。
    pub const TASK_NODE_PROGRESS: &str = "task.node_progress";
    /// 宿主任务引擎的 notify 节点发了通知：`{task_id, run_id, title, body}`（原文；标题为空时换成按宿主语言渲染的「任务」），广播。
    pub const TASK_NOTIFY: &str = "task.notify";
}

/// `hello.host.capabilities` 里追加的能力串：列出来的才支持。
pub mod capabilities {
    /// 上面的 `task.*` 方法与推送（两种宿主都列）。
    pub const TASK_RUN_HEADLESS: &str = "task.run.headless";
    /// 宿主一律追加的能力串。
    pub const STATIC: [&str; 1] = [TASK_RUN_HEADLESS];
}

/// 参数与应答字段名。
pub mod fields {
    pub const TASK_ID: &str = "task_id";
    pub const RUN_ID: &str = "run_id";
    pub const WAIT: &str = "wait";
    pub const START_INPUTS: &str = "start_inputs";
    pub const LIMIT: &str = "limit";
    pub const TASKS: &str = "tasks";
    pub const TASK: &str = "task";
    pub const RUNS: &str = "runs";
    pub const RUN: &str = "run";
    pub const ACTIVE: &str = "active";
    pub const CANCELLED: &str = "cancelled";
    pub const TRIGGER: &str = "trigger";
    pub const STARTED_AT: &str = "started_at";
    pub const STATUS: &str = "status";
    pub const NODE_ID: &str = "node_id";
    pub const NODE_TYPE: &str = "node_type";
    pub const SEQ: &str = "seq";
    pub const TITLE: &str = "title";
    pub const BODY: &str = "body";
    pub const REASON: &str = "reason";
    pub const DELEGATED: &str = "delegated";
}

/// `task.run` 应答里 `delegated` 的取值：这次运行交给谁了。
pub mod delegated {
    /// 图形版窗口（前端图引擎）。
    pub const WINDOW: &str = "window";
}

/// 错误里 `reason` 的取值。
pub mod reasons {
    /// 图形版开着窗口：请在窗口里运行。
    pub const WINDOW_OPEN: &str = "window_open";
}

/// 文案键（`tui:tasks.*`）。
pub mod keys {
    /// `task.run` 要转交窗口但窗口没接到。
    pub const WINDOW_OPEN: &str = "tui:tasks.bridge.windowOpen";
}
