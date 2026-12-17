//! SSH 远程工作区检索：优先走远端 `rg --json`（经 `remote::exec` 一次性执行，
//! 每个参数都用 `quote_posix` 转义，杜绝任意 shell 拼接注入）；远端没有 rg
//! 时退化到 [`super::sftp_walk`]（`degraded: true`）。

use super::accumulate::{effective_limit, FileAccumulator};
use super::codes;
use super::constants::{
    MODE_FILES, REMOTE_RG_PROBE_TIMEOUT, REMOTE_SEARCH_TIMEOUT, STATUS_CANCELLED, STATUS_OK,
    STATUS_TRUNCATED,
};
use super::engine_local::build_files_match;
use super::json_parse::parse_match_line;
use super::name_match::TextMatcher;
use super::rg_args::{build_content_args, build_files_args};
use super::rg_process::decode_process_output;
use super::types::{WorkspaceSearchRequest, WorkspaceSearchResult};
use crate::commands::error::SerializableError;
use crate::remote::connection::RemoteSession;
use crate::remote::constants::EXEC_OUTPUT_MAX_BYTES;
use crate::remote::exec::{quote_posix, run as exec_run, wrap_with_cwd};
use crate::state::AppState;
use tokio::sync::watch;

const RG_PROBE_COMMAND: &str = "command -v rg";

fn remote_err(e: impl std::fmt::Display) -> SerializableError {
    SerializableError::retryable(codes::WORKSPACE_SEARCH_REMOTE_FAILED, e.to_string())
}

async fn probe_rg(session: &RemoteSession) -> bool {
    match tokio::time::timeout(REMOTE_RG_PROBE_TIMEOUT, exec_run(session, RG_PROBE_COMMAND)).await {
        Ok(Ok(out)) => out.exit_code == 0,
        _ => false,
    }
}

fn build_remote_command(args: &[String]) -> String {
    let quoted: Vec<String> = args.iter().map(|a| quote_posix(a)).collect();
    format!("rg {}", quoted.join(" "))
}

async fn run_remote_rg(
    session: &RemoteSession,
    root: &str,
    req: &WorkspaceSearchRequest,
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<WorkspaceSearchResult, SerializableError> {
    let args = if req.mode == MODE_FILES {
        build_files_args(req, root)
    } else {
        build_content_args(req, root)
    };
    let command = wrap_with_cwd(root, &build_remote_command(&args));

    let sleep = tokio::time::sleep(REMOTE_SEARCH_TIMEOUT);
    tokio::pin!(sleep);
    let (exit_code, stdout, byte_capped, status) = tokio::select! {
        biased;
        _ = cancel_rx.changed() => {
            return Ok(FileAccumulator::new().into_result(req.search_id.clone(), STATUS_CANCELLED, false));
        }
        _ = &mut sleep => (None, String::new(), false, STATUS_TRUNCATED),
        res = exec_run(session, &command) => {
            let out = res.map_err(remote_err)?;
            let byte_capped = out.stdout.len() >= EXEC_OUTPUT_MAX_BYTES;
            (
                Some(out.exit_code),
                decode_process_output(&out.stdout),
                byte_capped,
                if byte_capped { STATUS_TRUNCATED } else { STATUS_OK },
            )
        }
    };

    let limit = effective_limit(req.limit);
    let mut acc = FileAccumulator::new();
    let mut truncated_by_limit = false;

    if req.mode == MODE_FILES {
        let matcher =
            TextMatcher::build(&req.query, req.case_sensitive, req.whole_word, req.regex)?;
        for line in stdout.lines() {
            let path = line.trim();
            if path.is_empty() || !matcher.is_match(path) {
                continue;
            }
            let m = build_files_match(path, &matcher, &req.query);
            if acc.push(path, vec![m], limit) {
                truncated_by_limit = true;
                break;
            }
        }
    } else {
        for line in stdout.lines() {
            let Some(parsed) = parse_match_line(line) else {
                continue;
            };
            if acc.push(&parsed.path, parsed.matches, limit) {
                truncated_by_limit = true;
                break;
            }
        }
    }

    if let Some(code) = exit_code {
        if !matches!(code, 0 | 1) && acc.match_count() == 0 && !byte_capped {
            return Err(SerializableError::new(
                codes::WORKSPACE_SEARCH_EXEC_FAILED,
                format!("remote ripgrep exited with {code}"),
            ));
        }
    }

    let final_status = if truncated_by_limit {
        STATUS_TRUNCATED
    } else {
        status
    };
    Ok(acc.into_result(req.search_id.clone(), final_status, false))
}

/// 远端检索入口：探测 rg → 有则走结构化 rg 检索，无则 SFTP 兜底遍历。
pub async fn run(
    state: &AppState,
    profile_id: &str,
    root: &str,
    req: &WorkspaceSearchRequest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<WorkspaceSearchResult, SerializableError> {
    let session = state
        .remote
        .session(profile_id)
        .await
        .map_err(crate::remote::RemoteError::into_serializable)?;

    if probe_rg(&session).await {
        run_remote_rg(&session, root, req, cancel_rx).await
    } else {
        let sftp = state
            .remote
            .sftp(profile_id)
            .await
            .map_err(crate::remote::RemoteError::into_serializable)?;
        let (acc, status) = super::sftp_walk::run(&sftp, root, &req.criteria(), cancel_rx).await?;
        Ok(acc.into_result(req.search_id.clone(), status, true))
    }
}
