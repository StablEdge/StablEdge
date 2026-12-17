use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct AgentOutputRecordRequest {
    pub idempotency_key: String,
    pub path: String,
    pub thread_id: String,
    #[serde(default)]
    pub turn_id: String,
    #[serde(default)]
    pub stream_id: Option<String>,
    #[serde(default)]
    pub tool_call_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub source: String,
    #[serde(default = "default_primary")]
    pub primary: bool,
}

fn default_primary() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct AgentOutputRow {
    pub id: String,
    pub idempotency_key: String,
    pub workspace_uuid: Option<String>,
    pub thread_id: String,
    pub turn_id: String,
    pub stream_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub file_name: String,
    pub stored_path: String,
    pub file_size: i64,
    pub mime_type: String,
    pub title: String,
    pub description: String,
    pub source: String,
    pub primary: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct AgentOutputCursor {
    pub created_at: i64,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct AgentOutputDeleteResult {
    /// `false`：索引行已删，但文件属于用户（找到 / 引用 / 修改过的既有文件）或早已不在，原样保留。
    pub file_deleted: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct AgentOutputRecentPage {
    pub items: Vec<AgentOutputRow>,
    pub next_cursor: Option<AgentOutputCursor>,
    /// 与本页同一过滤条件（全部 / 指定 thread）下的总条数，不受分页影响。
    pub total: u32,
    /// 按请求的 `group_boundaries`（非递增的 `created_at` 秒下界）分组计数：
    /// 第 i 组是 `[boundaries[i], boundaries[i-1])`（第 0 组无上界），最后多一组是早于
    /// 最后一个下界的条数，故长度为 `boundaries.len() + 1`；未传下界时为空数组。
    pub group_counts: Vec<u32>,
}
