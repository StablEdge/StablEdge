//! `/secure/search` 路由：只读检索统一经 Rust Security Gateway 执行。
//!
//! 本文件只做入参校验、路径裁决与本地 rg 执行；rg 参数在 `rg_args`，固定排除名单在
//! `constants` / `excludes`，输出过滤 / 脱敏 / 截断在 `output` 与 `private_filter`，SSH 成员检索在 `remote`。

mod constants;
mod excludes;
mod exit_code;
mod output;
mod private_filter;
mod remote;
mod rg_args;

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::workspace_search::rg_process::{run_rg_capture, RgRunError};
use axum::{extract::State, Json};
use excludes::{with_skip_notice, Excludes};
use exit_code::{classify, with_partial_notice, RgOutcome};
use output::{
    blocked_root_keys, content_lines, drop_protected_lines, filter_file_matches, truncate_lines,
};
use private_filter::LineShape;
use rg_args::{build_content_args, build_files_args};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const MODE_CONTENT: &str = "content";
const MODE_FILES: &str = "files";
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const DEFAULT_CONTEXT: usize = 0;
const MAX_CONTEXT: usize = 5;
const TIMEOUT_SECONDS: u64 = 20;
const MAX_OUTPUT_CHARS: usize = 32_768;
const NO_MATCHES: &str = "No matches found.";
const LOCAL_RG_LABEL: &str = "ripgrep";

#[derive(Deserialize)]
pub(crate) struct SearchRequest {
    query: String,
    path: String,
    mode: Option<String>,
    glob: Option<String>,
    regex: Option<bool>,
    case_sensitive: Option<bool>,
    context: Option<usize>,
    limit: Option<usize>,
    thread_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct SearchResponse {
    output: String,
    mode: String,
    truncated: bool,
}

fn bound(value: Option<usize>, default: usize, max: usize) -> usize {
    value.unwrap_or(default).clamp(1, max)
}

fn bound_context(value: Option<usize>) -> usize {
    value.unwrap_or(DEFAULT_CONTEXT).min(MAX_CONTEXT)
}

/// rg 退出码 1（无命中）对应的响应。无命中时更要告诉 Agent 跳过了哪些目录，
/// 否则它会把「没搜」当成「不存在」。
fn no_matches(mode: &str, excludes: Option<&Excludes>) -> SearchResponse {
    SearchResponse {
        output: with_skip_notice(NO_MATCHES.to_string(), excludes),
        mode: mode.to_string(),
        truncated: false,
    }
}

/// 委托给 `crate::workspace_search::rg_process::run_rg_capture` 共享的 spawn /
/// 超时 / 输出解码逻辑（需求 §1/§15：Security Gateway 与工作区检索共用同一套
/// ripgrep 执行基础设施，避免重复实现）。
async fn run_rg(
    state: &SecurityState,
    req: &SearchRequest,
    args: Vec<String>,
) -> Result<(i32, String, String), SecurityError> {
    let rg = crate::runtime_bin::resolve_rg(&state.resource_dir).ok_or_else(|| {
        SecurityError::SandboxExecution(
            "ripgrep executable not found; bundled resources/ripgrep/rg is missing and rg is not on PATH".into(),
        )
    })?;
    let cwd = {
        let guard = state.fs_guard.read().await;
        guard.default_cwd().to_path_buf()
    };
    tracing::info!(
        mode = req.mode.as_deref().unwrap_or(MODE_CONTENT),
        "search: cwd={} path_len={} query_len={}",
        cwd.display(),
        req.path.len(),
        req.query.len()
    );
    // 排队等 permit 的时间也算进同一个 20s 总超时；外层超时丢弃 future 时 rg 随 kill_on_drop 结束。
    let limit = Duration::from_secs(TIMEOUT_SECONDS);
    let queued = super::search_throttle::queued(run_rg_capture(&rg, &cwd, args, limit));
    let output = tokio::time::timeout(limit, queued)
        .await
        .map_err(|_| SecurityError::SandboxTimeout(TIMEOUT_SECONDS))?
        .map_err(|e| match e {
            RgRunError::Timeout(secs) => SecurityError::SandboxTimeout(secs),
            RgRunError::Spawn(m) | RgRunError::Wait(m) => SecurityError::SandboxExecution(m),
        })?;
    Ok((output.exit_code, output.stdout, output.stderr))
}

/// `POST /secure/search` — 使用受控 ripgrep 做只读内容/文件名检索。
pub(crate) async fn search(
    State(state): State<SecurityState>,
    Json(req): Json<SearchRequest>,
) -> Result<Json<SearchResponse>, SecurityError> {
    if req.query.trim().is_empty() {
        return Err(SecurityError::Validation("query is required".into()));
    }
    let mode = req.mode.as_deref().unwrap_or(MODE_CONTENT);
    if !matches!(mode, MODE_CONTENT | MODE_FILES) {
        return Err(SecurityError::Validation(
            "mode must be 'content' or 'files'".into(),
        ));
    }
    if let Some(target) =
        super::file_remote::try_remote(&state, &req.path, req.thread_id.as_deref()).await
    {
        return remote::search_remote(&state, &req, &target, mode)
            .await
            .map(Json);
    }
    let effective_path =
        resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let (resolved, log_policy) = {
        let guard = state.fs_guard.read().await;
        let path =
            guard.validate_read_path_for_thread(&effective_path, req.thread_id.as_deref())?;
        if !path.exists() {
            return Err(SecurityError::PathNotFound(req.path.clone()));
        }
        (path, guard.terminal_log_policy())
    };
    log_policy.ensure_visible(&resolved, &req.path).await?;
    let excludes = Excludes::for_local(&resolved, req.glob.as_deref());
    let path = resolved.to_string_lossy().to_string();
    let log_view = log_policy.search_view(&resolved, &path).await;
    let limit = bound(req.limit, DEFAULT_LIMIT, MAX_LIMIT);
    let args = if mode == MODE_FILES {
        build_files_args(&req, &path, &excludes)
    } else {
        build_content_args(&req, &path, &excludes)
    };
    let (code, stdout, stderr) = run_rg(&state, &req, args).await?;
    let partial = match classify(LOCAL_RG_LABEL, &req.query, code, &stdout, &stderr)? {
        RgOutcome::NoMatch => return Ok(Json(no_matches(mode, Some(&excludes)))),
        RgOutcome::Matched { partial } => partial,
    };
    let stdout = match &log_view {
        Some(view) => view.apply(&stdout),
        None => stdout,
    };
    let blocked_roots = blocked_root_keys(&state).await;
    let (output, truncated) = if mode == MODE_FILES {
        filter_file_matches(&req, &stdout, limit, &blocked_roots)?
    } else {
        truncate_lines(
            drop_protected_lines(content_lines(&stdout), &blocked_roots, LineShape::Content),
            limit,
        )
    };
    Ok(Json(SearchResponse {
        output: with_skip_notice(with_partial_notice(output, partial), Some(&excludes)),
        mode: mode.to_string(),
        truncated,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn req(query: &str) -> SearchRequest {
        SearchRequest {
            query: query.to_string(),
            path: ".".to_string(),
            mode: None,
            glob: None,
            regex: None,
            case_sensitive: None,
            context: None,
            limit: None,
            thread_id: None,
        }
    }

    #[test]
    fn bounds_clamp_limit_and_context() {
        assert_eq!(bound(None, DEFAULT_LIMIT, MAX_LIMIT), DEFAULT_LIMIT);
        assert_eq!(bound(Some(0), DEFAULT_LIMIT, MAX_LIMIT), 1);
        assert_eq!(
            bound(Some(MAX_LIMIT + 1), DEFAULT_LIMIT, MAX_LIMIT),
            MAX_LIMIT
        );
        assert_eq!(bound_context(Some(MAX_CONTEXT + 1)), MAX_CONTEXT);
    }

    /// SFTP 兜底的检索条件：mode 缺省按内容检索，glob 进 include，limit 照网关上限夹取。
    #[test]
    fn sftp_criteria_maps_gateway_request() {
        use crate::workspace_search::types::WorkspaceSearchCriteria;

        let mut r = req("needle");
        r.glob = Some("*.rs".to_string());
        r.regex = Some(true);
        r.context = Some(MAX_CONTEXT);
        r.limit = Some(MAX_LIMIT + 1);
        assert_eq!(
            remote::sftp_criteria(&r),
            WorkspaceSearchCriteria {
                mode: MODE_CONTENT.to_string(),
                query: "needle".to_string(),
                case_sensitive: false,
                whole_word: false,
                regex: true,
                include: vec!["*.rs".to_string()],
                exclude: Vec::new(),
                limit: MAX_LIMIT as u32,
            }
        );

        r.mode = Some(MODE_FILES.to_string());
        r.case_sensitive = Some(true);
        r.limit = None;
        let files = remote::sftp_criteria(&r);
        assert_eq!(files.mode, MODE_FILES);
        assert!(files.case_sensitive);
        assert_eq!(files.limit, DEFAULT_LIMIT as u32);
    }

    #[test]
    fn no_matches_response_is_not_truncated() {
        let response = no_matches(MODE_FILES, None);
        assert_eq!(response.output, NO_MATCHES);
        assert_eq!(response.mode, MODE_FILES);
        assert!(!response.truncated);
    }

    /// 无命中也附跳过提示：首行仍是 NO_MATCHES（前端按首行判无结果），提示点名公开目录。
    #[test]
    fn no_matches_response_carries_the_skip_notice() {
        let excludes = Excludes::for_local(std::path::Path::new("ws"), None);
        let response = no_matches(MODE_CONTENT, Some(&excludes));
        let mut lines = response.output.lines();
        assert_eq!(lines.next(), Some(NO_MATCHES));
        let notice = lines.next().unwrap();
        assert!(notice.contains("node_modules"));
        assert!(!notice.contains(crate::security::fs_guard::PRIVATE_DATA_DIR));
    }
}
