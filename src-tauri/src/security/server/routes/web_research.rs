//! `/secure/web_research/*` 路由（薄转发）。
//!
//! Sidecar 的 `fetch_page` / `web_search` 经本路由表达意图；HTML 抽取与 SERP
//! 解析在 [`crate::web_research`] 完成。HTTP fetch ≠ 第二浏览器运行时（SEC8）。

use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::web_research::{self, WebResearchError};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct FetchPageRequest {
    url: String,
    #[serde(default)]
    timeout_secs: Option<u64>,
    /// 发起的会话与判约束用的 thread（Q315 执行封顶）。
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    gate_thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct WebSearchRequest {
    query: String,
    #[serde(default)]
    max_results: Option<usize>,
    #[serde(default)]
    provider: Option<String>,
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    gate_thread_id: Option<String>,
}

/// 外部任务执行封顶（Q315）：`no_exec` 下不联网读取；判约束用 `gate_thread_id`，缺失时用 `thread_id`。
async fn exec_gate(
    state: &SecurityState,
    ids: (&Option<String>, &Option<String>),
    category: crate::issues::exec_cap::ExecCategory,
) -> Result<(), SecurityError> {
    let (gate, thread) = ids;
    let thread = crate::issues::binding::thread_of(gate.clone()).or_else(|| thread.clone());
    let origin = crate::issues::exec_cap::ExecOrigin::Agent;
    crate::issues::exec_cap::guard(state.user_root(), thread, origin, category)
        .await
        .map_err(|denied| SecurityError::Unauthorized(denied.message))
}

#[derive(Serialize)]
pub(crate) struct FetchPageResponse {
    url: String,
    final_url: String,
    title: Option<String>,
    content_markdown: String,
    truncated: bool,
    content_type: String,
}

#[derive(Serialize)]
pub(crate) struct SearchResultItemResponse {
    title: String,
    url: String,
    snippet: String,
}

#[derive(Serialize)]
pub(crate) struct WebSearchResponse {
    results: Vec<SearchResultItemResponse>,
    provider: String,
    query: String,
}

fn map_error(error: WebResearchError) -> SecurityError {
    match error {
        WebResearchError::Validation(m)
        | WebResearchError::Insecure(m)
        | WebResearchError::Disabled(m)
        | WebResearchError::Parse(m)
        | WebResearchError::TooLarge(m) => SecurityError::Validation(m),
        WebResearchError::Network(m) => SecurityError::SandboxExecution(m),
        WebResearchError::Internal(m) => SecurityError::SandboxExecution(m),
    }
}

/// `POST /secure/web_research/fetch`
pub(crate) async fn web_research_fetch(
    State(state): State<SecurityState>,
    Json(req): Json<FetchPageRequest>,
) -> Result<Json<FetchPageResponse>, SecurityError> {
    let category = crate::issues::exec_cap::ExecCategory::WebFetch;
    exec_gate(&state, (&req.gate_thread_id, &req.thread_id), category).await?;
    let result = web_research::fetch_page(&state.user_root(), &req.url, req.timeout_secs)
        .await
        .map_err(map_error)?;
    Ok(Json(FetchPageResponse {
        url: result.url,
        final_url: result.final_url,
        title: result.title,
        content_markdown: result.content_markdown,
        truncated: result.truncated,
        content_type: result.content_type,
    }))
}

/// `POST /secure/web_research/search`
pub(crate) async fn web_research_search(
    State(state): State<SecurityState>,
    Json(req): Json<WebSearchRequest>,
) -> Result<Json<WebSearchResponse>, SecurityError> {
    let category = crate::issues::exec_cap::ExecCategory::WebSearch;
    exec_gate(&state, (&req.gate_thread_id, &req.thread_id), category).await?;
    let result = web_research::search_web(
        &state.user_root(),
        &req.query,
        req.max_results,
        req.provider.as_deref(),
    )
    .await
    .map_err(map_error)?;
    Ok(Json(WebSearchResponse {
        results: result
            .results
            .into_iter()
            .map(|item| SearchResultItemResponse {
                title: item.title,
                url: item.url,
                snippet: item.snippet,
            })
            .collect(),
        provider: result.provider,
        query: result.query,
    }))
}
