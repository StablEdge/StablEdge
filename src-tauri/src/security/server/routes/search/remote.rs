//! SSH 成员检索：优先远端 rg；没有 rg 时复用 workspace_search 的 SFTP 递归兜底。
//! 所有 shell 参数均经 quote_posix，路径边界已由 `RemoteTarget` 校验。

use super::super::super::SecurityState;
use super::super::file_remote::RemoteTarget;
use super::excludes::{with_skip_notice, Excludes};
use super::exit_code::{classify, with_partial_notice, RgOutcome};
use super::output::{content_lines, drop_protected_lines, filter_file_matches, truncate_lines};
use super::private_filter::LineShape;
use super::rg_args::{build_content_args, build_files_args};
use super::{
    bound, no_matches, SearchRequest, SearchResponse, DEFAULT_LIMIT, MAX_LIMIT, MODE_CONTENT,
    MODE_FILES, TIMEOUT_SECONDS,
};
use crate::security::error::SecurityError;
use crate::workspace_search::types::WorkspaceSearchCriteria;
use std::time::Duration;
use tokio::sync::watch;

/// 探测远端是否装有 rg 的超时（秒）。
const RG_PROBE_TIMEOUT_SECONDS: u64 = 5;
const REMOTE_RG_LABEL: &str = "remote ripgrep";

/// 远端检索的完整处理：执行、退出码判定、输出过滤与截断。
pub(super) async fn search_remote(
    state: &SecurityState,
    req: &SearchRequest,
    target: &RemoteTarget,
    mode: &str,
) -> Result<SearchResponse, SecurityError> {
    let limit = bound(req.limit, DEFAULT_LIMIT, MAX_LIMIT);
    let (code, stdout, stderr, excludes) = run_remote_search(state, req, target).await?;
    let partial = match classify(REMOTE_RG_LABEL, &req.query, code, &stdout, &stderr)? {
        RgOutcome::NoMatch => return Ok(no_matches(mode, excludes.as_ref())),
        RgOutcome::Matched { partial } => partial,
    };
    let (output, truncated) = if mode == MODE_FILES {
        filter_file_matches(req, &stdout, limit, &[])?
    } else {
        let lines = drop_protected_lines(content_lines(&stdout), &[], LineShape::Content);
        truncate_lines(lines, limit)
    };
    Ok(SearchResponse {
        output: with_skip_notice(with_partial_notice(output, partial), excludes.as_ref()),
        mode: mode.to_string(),
        truncated,
    })
}

/// 远端 rg 的退出码、stdout、stderr，以及本次实际排除的名单（SFTP 兜底不走这套名单，
/// 用 `workspace_search` 自己的默认排除，故为 `None`，不附跳过提示）。
type RemoteSearchOutput = (i32, String, String, Option<Excludes>);

/// 远端没有 rg 时交给 SFTP 兜底的检索条件。兜底不出上下文行，`context` 只在 rg 参数里生效。
pub(super) fn sftp_criteria(req: &SearchRequest) -> WorkspaceSearchCriteria {
    WorkspaceSearchCriteria {
        mode: req.mode.clone().unwrap_or_else(|| MODE_CONTENT.to_string()),
        query: req.query.clone(),
        case_sensitive: req.case_sensitive.unwrap_or(false),
        whole_word: false,
        regex: req.regex.unwrap_or(false),
        include: req.glob.clone().into_iter().collect(),
        exclude: Vec::new(),
        limit: bound(req.limit, DEFAULT_LIMIT, MAX_LIMIT) as u32,
    }
}

async fn run_remote_search(
    state: &SecurityState,
    req: &SearchRequest,
    target: &RemoteTarget,
) -> Result<RemoteSearchOutput, SecurityError> {
    let session = state
        .remote
        .session(&target.profile_id)
        .await
        .map_err(|e| SecurityError::SandboxExecution(e.to_string()))?;
    let probe = tokio::time::timeout(
        Duration::from_secs(RG_PROBE_TIMEOUT_SECONDS),
        crate::remote::exec::run(&session, "command -v rg"),
    )
    .await;
    if matches!(probe, Ok(Ok(ref output)) if output.exit_code == 0) {
        // 远端起点按 `/` 切段，与本地同一套「起点含排除名就不排除」判定。
        let excludes = Excludes::for_remote(&target.path, req.glob.as_deref());
        let args = if req.mode.as_deref().unwrap_or(MODE_CONTENT) == MODE_FILES {
            build_files_args(req, &target.path, &excludes)
        } else {
            build_content_args(req, &target.path, &excludes)
        };
        let command = format!(
            "rg {}",
            args.iter()
                .map(|arg| crate::remote::exec::quote_posix(arg))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let wrapped = crate::remote::exec::wrap_with_cwd(&target.root, &command);
        let output = tokio::time::timeout(
            Duration::from_secs(TIMEOUT_SECONDS),
            crate::remote::exec::run(&session, &wrapped),
        )
        .await
        .map_err(|_| SecurityError::SandboxTimeout(TIMEOUT_SECONDS))?
        .map_err(|e| SecurityError::SandboxExecution(e.to_string()))?;
        return Ok((
            output.exit_code,
            String::from_utf8_lossy(&output.stdout).into_owned(),
            String::from_utf8_lossy(&output.stderr).into_owned(),
            Some(excludes),
        ));
    }

    let sftp = state
        .remote
        .sftp(&target.profile_id)
        .await
        .map_err(|e| SecurityError::SandboxExecution(e.to_string()))?;
    let criteria = sftp_criteria(req);
    let (_cancel_tx, cancel_rx) = watch::channel(false);
    // 网关只要命中本身，不区分遍历的结束状态（截断由下游 `truncate_lines` 按 limit 判定）。
    let (acc, _walk_status) =
        crate::workspace_search::sftp_walk::run(&sftp, &target.path, &criteria, cancel_rx)
            .await
            .map_err(|e| SecurityError::SandboxExecution(e.to_string()))?;
    let groups = acc.into_groups();
    let lines = if criteria.mode == MODE_FILES {
        groups.into_iter().map(|file| file.path).collect()
    } else {
        groups
            .into_iter()
            .flat_map(|file| {
                file.matches
                    .into_iter()
                    .map(move |m| format!("{}:{}:{}", file.path, m.line, m.preview))
            })
            .collect::<Vec<_>>()
    };
    Ok((0, lines.join("\n"), String::new(), None))
}
