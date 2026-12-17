//! `/secure/cli/index` 的网关 DTO（snake_case，与 `/secure/mcp/*` 同风格，不导出 specta）。
//! 请求体宽进：多带的字段忽略；样本在 `tests/fixtures/cli_index_request_samples.json`。

use super::filter;
use super::types::CliToolEntry;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct IndexRequest {
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexTool {
    pub name: String,
    pub summary: String,
    pub secret_env_names: Vec<String>,
    /// 与 `CliAvailableTool::invocation` 同值（[`filter::invocation`]）。
    pub invocation: String,
    /// 登记的绝对路径（仅本机路径条目）：按名字调用不通，或参数含 cmd 特殊字符时的后备写法。
    /// npx 条目与没有路径的条目不带这个字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexResponse {
    pub tools: Vec<IndexTool>,
}

/// 网关索引：经唯一筛选函数 [`filter::available`] 取名单，再投影成网关字段。
pub fn index_response(entries: &[CliToolEntry]) -> IndexResponse {
    let is_npx = |name: &str| {
        entries
            .iter()
            .any(|entry| entry.name == name && entry.npx_spec.is_some())
    };
    let tools = filter::available(entries)
        .into_iter()
        .map(|tool| IndexTool {
            path: tool.path.filter(|_| !is_npx(&tool.name)),
            name: tool.name,
            summary: tool.summary,
            secret_env_names: tool.secret_env_names,
            invocation: tool.invocation,
        })
        .collect();
    IndexResponse { tools }
}
