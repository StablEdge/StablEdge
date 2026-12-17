//! 任务档的线上常量，与宿主 `tui_bridge/protocol_task_draft.rs` 对齐，改名两边一起改。
//! 终端目前只接改图推送；草稿方法（`task.draft.*`）还没有斜杠命令用，不抄。

pub mod events {
    /// 任务档里模型做了一次改图 / 存盘 / 试运行：`{thread_id, turn_id, task_id, operation, success, params}`。
    pub const TASK_GRAPH_CHANGED: &str = "task.graph_changed";
}

/// 推送字段名。
pub mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const OPERATION: &str = "operation";
    pub const SUCCESS: &str = "success";
    pub const PARAMS: &str = "params";
}

/// `params` 里的键（宿主 `task_graph::ops::summary_params`）；文案模板里的占位符同名。
pub mod params {
    pub const NODE_ID: &str = "node_id";
    pub const LABEL: &str = "label";
    pub const FROM_NODE: &str = "from_node";
    pub const FROM_PORT: &str = "from_port";
    pub const TO_NODE: &str = "to_node";
    pub const TO_PORT: &str = "to_port";
    pub const KEYS: &str = "keys";
    pub const TASK_NAME: &str = "task_name";
    pub const STATUS: &str = "status";
    pub const SUMMARY: &str = "summary";
    pub const ERROR: &str = "error";
    pub const CODE: &str = "code";
    /// 模板会用到的全部参数：推送里缺的按「—」补，免得占位符原样漏出来。
    pub const ALL: [&str; 12] = [
        NODE_ID, LABEL, FROM_NODE, FROM_PORT, TO_NODE, TO_PORT, KEYS, TASK_NAME, STATUS, SUMMARY,
        ERROR, CODE,
    ];
}

/// 有专门一行文案的操作名（宿主 `task_graph::constants::ops`）；文案键是 `tui:taskmode.op.<名>`。
pub const KNOWN_OPERATIONS: [&str; 12] = [
    "graph_snapshot",
    "graph_add_node",
    "graph_remove_node",
    "graph_update_node_config",
    "graph_connect",
    "graph_disconnect",
    "graph_set_task_meta",
    "graph_run_task",
    "graph_run_result",
    "task_list",
    "task_new",
    "task_open",
];
