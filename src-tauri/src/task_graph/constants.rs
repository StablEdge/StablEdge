//! 宿主改图的常量：操作名、画布形状里的字面值、草稿段的键、截断与布局。
//!
//! 取值逐一对照前端（`src/features/task/constants.ts`、`builder/graphOpApplier.ts`、
//! `graphAdapter.ts`、`chat/chatTaskDraft.ts`）；操作名另有单测对照 `task-builder-schemas.json`。

/// 与 sidecar `task_builder/constants.py`、前端 `TASK_GRAPH_OPERATION` 同值的操作名。
pub(crate) mod ops {
    pub const SNAPSHOT: &str = "graph_snapshot";
    pub const ADD_NODE: &str = "graph_add_node";
    pub const REMOVE_NODE: &str = "graph_remove_node";
    pub const UPDATE_NODE_CONFIG: &str = "graph_update_node_config";
    pub const CONNECT: &str = "graph_connect";
    pub const DISCONNECT: &str = "graph_disconnect";
    pub const SET_TASK_META: &str = "graph_set_task_meta";
    pub const RUN_TASK: &str = "graph_run_task";
    pub const RUN_RESULT: &str = "graph_run_result";
    pub const TASK_LIST: &str = "task_list";
    pub const TASK_NEW: &str = "task_new";
    pub const TASK_OPEN: &str = "task_open";
}

/// 操作参数名（sidecar 工具入参，snake_case）。
pub(crate) mod args {
    pub const NODE_TYPE: &str = "node_type";
    pub const CONFIG: &str = "config";
    pub const AFTER: &str = "after";
    pub const NODE_ID: &str = "node_id";
    pub const PATCH: &str = "patch";
    pub const FROM_NODE: &str = "from_node";
    pub const FROM_PORT: &str = "from_port";
    pub const TO_NODE: &str = "to_node";
    pub const TO_PORT: &str = "to_port";
    pub const NAME: &str = "name";
    pub const DESCRIPTION: &str = "description";
    pub const SCHEDULE: &str = "schedule";
    pub const KIND: &str = "kind";
    pub const EXPR: &str = "expr";
    pub const ENABLED: &str = "enabled";
    pub const TASK_ID: &str = "task_id";
}

/// 画布（React Flow）形状里的字面值。
pub(crate) mod flow {
    pub const NODE_KIND: &str = "workflowNode";
    pub const EDGE_KIND: &str = "dataFlowEdge";
    pub const RUN_STATUS_IDLE: &str = "idle";
    /// 新节点落点：第 n 个节点放在 `BASE + n * STEP`（x、y 同值）。
    pub const NODE_POSITION_BASE: f64 = 160.0;
    pub const NODE_POSITION_STEP: f64 = 48.0;
    /// 没有存盘坐标时的自动布局网格。
    pub const LAYOUT_COL_WIDTH: f64 = 320.0;
    pub const LAYOUT_ROW_HEIGHT: f64 = 180.0;
    pub const LAYOUT_MARGIN_X: f64 = 40.0;
    pub const LAYOUT_MARGIN_Y: f64 = 40.0;
    /// 端口类型缺省（连线没有源端口类型时）。
    pub const DATA_TYPE_ANY: &str = "any";
    /// 画布边没有端口信息时 `flowToTaskGraph` 的缺省端口。
    pub const DEFAULT_PORT: &str = "trigger";
}

/// 节点类型里有特别处理的几种。
pub(crate) mod node_types {
    pub const START: &str = "start";
    pub const END: &str = "end";
    pub const SCRIPT: &str = "script";
    /// `subgraph` 里不允许出现的节点类型（前端 `validateBuilderSubgraph`）。
    pub const SUBGRAPH_FORBIDDEN: [&str; 3] = ["iteration", "loop", "human_review"];
}

/// 节点配置里有特别处理的键。
pub(crate) mod config_keys {
    pub const SUBGRAPH: &str = "subgraph";
    pub const SCRIPT_FILE: &str = "scriptFile";
    pub const SOURCE_DRAFT: &str = "sourceDraft";
    pub const RUNTIME: &str = "runtime";
    pub const RUNTIME_NODE: &str = "node";
    /// start 动态输出口的来源字段及其项的键。
    pub const FIELD_ID: &str = "id";
    pub const FIELD_TYPE: &str = "type";
}

/// 配置字段的 kind（`nodeSpec.ts::ConfigFieldKind`）。
pub(crate) mod field_kinds {
    pub const NUMBER: &str = "number";
    pub const STRING_LIST: &str = "string[]";
    pub const RECORD: &str = "record";
    pub const GRAPH: &str = "graph";
    pub const FIELDS: &str = "fields";
    pub const CLAUSES: &str = "clauses";
}

/// 条件子句的取值（`nodeSpec.ts::CONDITION_OPERATORS`）；不在其中的按 `is`。
pub(crate) const CONDITION_OPERATORS: [&str; 14] = [
    "is",
    "is_not",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "empty",
    "not_empty",
    "eq",
    "ne",
    "gt",
    "lt",
    "ge",
    "le",
];
pub(crate) const CONDITION_OPERATOR_DEFAULT: &str = "is";
pub(crate) const CLAUSE_LEFT: &str = "left";
pub(crate) const CLAUSE_OPERATOR: &str = "operator";
pub(crate) const CLAUSE_RIGHT: &str = "right";

/// 任务调度档（草稿元信息 `scheduleKind`）。
pub(crate) mod schedule {
    pub const NONE: &str = "none";
    pub const INTERVAL: &str = "interval";
    pub const DAILY: &str = "daily";
    pub const KINDS: [&str; 3] = [NONE, INTERVAL, DAILY];
}

/// 草稿段：会话里 `segType = "task_draft"` 的段，草稿在 `metadata.taskDraft`。
pub(crate) const TASK_DRAFT_SEG_TYPE: &str = "task_draft";
pub(crate) const META_TASK_DRAFT: &str = "taskDraft";

/// 任务 id：`task_{毫秒 base36}_{随机 base36}`（前端 `makeTaskId`）。
pub(crate) const TASK_ID_PREFIX: &str = "task_";
pub(crate) const TASK_ID_RANDOM_LEN: usize = 6;
pub(crate) const BASE36_RADIX: u32 = 36;

/// 回给模型的运行结果单段上限（前端 `TASK_BUILDER_RESULT_MAX_CHARS`）。
pub(crate) const RESULT_MAX_CHARS: usize = 12_000;
pub(crate) const TRUNCATION_MARK: char = '\u{2026}';

/// 回给模型的文案（`tasks` 命名空间，按宿主界面语言渲染，同图形版 `tTasks`）。
pub(crate) mod text_keys {
    pub const BUILDER_FAILED: &str = "tasks:builder.errorFailed";
    pub const UNTITLED: &str = "tasks:chatDraft.untitled";
    pub const NO_RUN_RESULT: &str = "tasks:chatDraft.noRunResult";
    pub const CONFLICT: &str = "tasks:chatDraft.conflict";
    pub const TASK_NOT_FOUND: &str = "tasks:chatDraft.taskNotFound";
    pub const NAMESPACE_PREFIX: &str = "tasks:";
}
