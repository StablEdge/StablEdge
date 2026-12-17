//! 终端任务档的桥协议常量：方法名、推送事件名、`hello.host.capabilities` 里追加的能力串、字段名。
//! 实现在 `task_draft.rs`（草稿方法）与 `turn_task_graph.rs`（轮内改图与推送）；改图本体在
//! `crate::task_graph`。命名对齐 `task.review.*`。

/// 方法名。
pub mod methods {
    /// 这条对话里各任务的草稿：`{thread_id}` → `{current_task_id, drafts: [{task_id, name, saved, dirty, node_count}]}`（最近的在前）。
    pub const TASK_DRAFT_LIST: &str = "task.draft.list";
    /// 一个任务的草稿：`{thread_id, task_id?}`（缺省当前任务）→ `{task_id, name, saved, dirty, saved_at, graph}`；`graph` 同回给模型的快照 `{meta, nodes, edges}`。
    pub const TASK_DRAFT_GET: &str = "task.draft.get";
    /// 把草稿存进任务中心：`{thread_id, task_id?}` → `{task_id, name, saved_at}`。这条对话正在跑一轮时回 `TURN_BUSY`；校验、冲突失败带 §84 / 任务存储的码。
    pub const TASK_DRAFT_SAVE: &str = "task.draft.save";
}

/// 推送事件名。
pub mod events {
    /// 任务档里模型做了一次改图 / 存盘 / 试运行：`{thread_id, turn_id, task_id, operation, success, params}`，广播。
    /// `params` 是终端逐行显示用的参数（节点、端口、显示名、错误文字与码、试运行摘要等，键见 `task_graph::ops::summary_params`）。
    pub const TASK_GRAPH_CHANGED: &str = "task.graph_changed";
}

/// `hello.host.capabilities` 里追加的能力串：列出来的才支持（与方法名同名）。
pub mod capabilities {
    use super::methods;

    /// 宿主一律追加的能力串。
    pub const STATIC: [&str; 3] = [
        methods::TASK_DRAFT_LIST,
        methods::TASK_DRAFT_GET,
        methods::TASK_DRAFT_SAVE,
    ];
}

/// 参数与应答字段名。
pub mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const TURN_ID: &str = "turn_id";
    pub const TASK_ID: &str = "task_id";
    pub const CURRENT_TASK_ID: &str = "current_task_id";
    pub const DRAFTS: &str = "drafts";
    pub const NAME: &str = "name";
    pub const SAVED: &str = "saved";
    pub const SAVED_AT: &str = "saved_at";
    pub const DIRTY: &str = "dirty";
    pub const GRAPH: &str = "graph";
    pub const OPERATION: &str = "operation";
    pub const SUCCESS: &str = "success";
    pub const PARAMS: &str = "params";
}
