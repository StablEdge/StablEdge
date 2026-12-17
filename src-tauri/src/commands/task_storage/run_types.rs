//! Task 运行记录 wire 类型。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum TaskRunStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Timeout,
    Cancelled,
    /// 调度错过（睡眠 / 重启后过期触发点），不经 `queued`（设计 §5.4）。
    Skipped,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum TaskTrigger {
    Manual,
    Schedule,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunRecord {
    pub schema_version: u32,
    pub run_id: String,
    pub task_id: String,
    pub trigger: TaskTrigger,
    pub status: TaskRunStatus,
    pub started_at: String,
    pub finished_at: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub node_runs: Vec<TaskNodeRun>,
    /// 整次运行的执行日志 JSON（`ExecutionLogEntry[]`），整体截断到 64KB。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logs: Option<String>,
}

/// 节点级运行记录。agent 节点填 `thread_ref` / `artifacts`；script 节点填
/// `exit_code` / `stdout` / `stderr` / `truncated`。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskNodeRun {
    pub node_id: String,
    /// 节点类型名（与 TaskNode 的 `type` tag 同值，冗余存储便于独立阅读）。
    #[serde(rename = "type")]
    pub node_type: String,
    pub status: TaskRunStatus,
    pub started_at: String,
    pub finished_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_ref: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<TaskRunArtifact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
    /// 真实执行序号（1 起）。旧记录缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    /// 该步输出 JSON 预览，单节点截断到 8KB。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outputs_preview: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunArtifact {
    pub file_name: String,
    pub stored_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<HashMap<String, String>>,
}
