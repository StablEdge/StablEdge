//! 提交（§4.3）：只提交勾选的文件，或在合并中「完成合并」。
//!
//! - 普通模式：勾选的未跟踪文件先 `git add -- <paths>`，再
//!   `git commit --only -F <信息文件> -- <勾选路径 + 重命名原路径>`；外部已暂存但未勾选的
//!   文件不会被带进提交，提交后仍留在暂存区。提交失败时撤回本次 `add`。
//! - 完成合并模式：仓库必须在合并中且没有未解决冲突，执行 `git commit -F <信息文件>`，
//!   信息为空时取 `.git/MERGE_MSG`。
//! - 钩子正常执行（不提供 `--no-verify`），失败时返回钩子输出末尾；超时单独设置，可取消。

use std::io::Write;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;
use crate::git_status::op_state::{merge_message, GitOperation};

use super::auth_env::RepoCtx;
use super::commit_constants as cc;
use super::commit_paths::{parse_entries, plan_paths, relative_path, StatusEntry};
use super::hook_output::{classify_commit_failure, hooks_present};
use super::switch::current_branch;
use super::sync_constants as sc;
use super::{codes, constants as c, identity, op_state};

/// 提交方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CommitMode {
    /// 只提交勾选的文件。
    Normal,
    /// 完成合并：提交全部合并结果，不允许部分勾选。
    Merge,
}

/// `git_commit` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitRequest {
    /// 勾选的文件（绝对路径，来自 `git_status.changes`）；完成合并模式忽略。
    pub paths: Vec<String>,
    pub message: String,
    pub mode: CommitMode,
}

/// `git_commit` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResponse {
    /// 新提交的完整提交号与短提交号。
    pub commit: String,
    pub short: String,
    pub branch: Option<String>,
}

/// 提交信息：去首尾空白、限长；完成合并模式为空时取 `MERGE_MSG`。
fn resolve_message(ctx: &RepoCtx, request: &GitCommitRequest) -> Result<String, GitStatusError> {
    let mut message = request.message.trim().to_string();
    if message.is_empty() && request.mode == CommitMode::Merge {
        message = merge_message(&ctx.root).unwrap_or_default();
    }
    if message.is_empty() || message.len() > cc::COMMIT_MESSAGE_MAX_BYTES {
        return Err(GitStatusError::new(
            codes::COMMIT_FAILED,
            "提交信息为空或过长".to_string(),
        ));
    }
    Ok(message)
}

fn message_file(message: &str) -> Result<tempfile::NamedTempFile, GitStatusError> {
    let fail = |e: std::io::Error| {
        GitStatusError::new(codes::COMMIT_FAILED, format!("写入提交信息失败: {e}"))
    };
    let mut file = tempfile::Builder::new()
        .prefix(cc::MESSAGE_FILE_PREFIX)
        .suffix(cc::MESSAGE_FILE_SUFFIX)
        .tempfile()
        .map_err(fail)?;
    file.write_all(message.as_bytes()).map_err(fail)?;
    file.flush().map_err(fail)?;
    Ok(file)
}

async fn status_entries(ctx: &RepoCtx) -> Result<Vec<StatusEntry>, GitStatusError> {
    let args = [
        sc::ARG_STATUS,
        sc::ARG_PORCELAIN_V1,
        sc::ARG_UNTRACKED_ALL,
        sc::ARG_NUL,
    ];
    let out = ctx
        .run_ok(&args, DEFAULT_TIMEOUT, codes::COMMIT_FAILED, sc::ARG_STATUS)
        .await?;
    Ok(parse_entries(&out.stdout))
}

async fn rev(ctx: &RepoCtx, short: bool) -> String {
    let mut args = vec![sc::ARG_REV_PARSE];
    if short {
        args.push(cc::ARG_SHORT);
    }
    args.push(sc::ARG_HEAD);
    match ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::COMMIT_FAILED,
            sc::ARG_REV_PARSE,
        )
        .await
    {
        Ok(out) if out.exit_code == Some(0) => {
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        }
        _ => String::new(),
    }
}

/// 普通模式的参数；返回本次需要先 `add` 的未跟踪文件。
async fn normal_args(
    ctx: &RepoCtx,
    request: &GitCommitRequest,
) -> Result<(Vec<String>, Vec<String>), GitStatusError> {
    op_state::ensure_idle(ctx, "提交").await?;
    if request.paths.is_empty() || request.paths.len() > cc::COMMIT_MAX_PATHS {
        return Err(GitStatusError::new(
            codes::NOTHING_TO_COMMIT,
            "没有勾选要提交的文件".to_string(),
        ));
    }
    let selected = request
        .paths
        .iter()
        .map(|p| relative_path(&ctx.root, p))
        .collect::<Result<Vec<_>, _>>()?;
    let entries = status_entries(ctx).await?;
    let (untracked, all) = plan_paths(&selected, &entries);
    Ok((untracked, all))
}

async fn run_add(ctx: &RepoCtx, paths: &[String], undo: bool) -> Result<(), GitStatusError> {
    if paths.is_empty() {
        return Ok(());
    }
    let mut args: Vec<&str> = if undo {
        vec![cc::ARG_RESET, cc::ARG_QUIET, cc::ARG_END_OF_OPTIONS]
    } else {
        vec![c::ARG_ADD, cc::ARG_END_OF_OPTIONS]
    };
    args.extend(paths.iter().map(String::as_str));
    ctx.run_ok(&args, DEFAULT_TIMEOUT, codes::ADD_FAILED, c::ARG_ADD)
        .await
        .map(|_| ())
}

/// 执行提交。调用方已持仓库锁、挂好取消信号与钩子 PATH。
pub(super) async fn commit(
    ctx: &RepoCtx,
    request: &GitCommitRequest,
) -> Result<GitCommitResponse, GitStatusError> {
    let message = resolve_message(ctx, request)?;
    identity::require_identity(ctx).await?;
    let (untracked, paths) = match request.mode {
        CommitMode::Normal => normal_args(ctx, request).await?,
        CommitMode::Merge => {
            let conflicts =
                op_state::ensure_operation(ctx, GitOperation::Merging, "完成合并").await?;
            if !conflicts.is_empty() {
                return Err(GitStatusError::new(
                    codes::OPERATION_IN_PROGRESS,
                    format!("还有 {} 个文件未解决冲突", conflicts.len()),
                ));
            }
            (Vec::new(), Vec::new())
        }
    };
    let file = message_file(&message)?;
    let file_path = file.path().to_string_lossy().into_owned();
    let mut args: Vec<&str> = vec![c::ARG_COMMIT, cc::ARG_CLEANUP_WHITESPACE];
    if request.mode == CommitMode::Normal {
        args.push(cc::ARG_ONLY);
    }
    args.extend([cc::ARG_MESSAGE_FILE, file_path.as_str()]);
    if request.mode == CommitMode::Normal {
        args.push(cc::ARG_END_OF_OPTIONS);
        args.extend(paths.iter().map(String::as_str));
    }

    run_add(ctx, &untracked, false).await?;
    let result = ctx
        .run(
            &args,
            cc::COMMIT_TIMEOUT,
            codes::COMMIT_FAILED,
            c::ARG_COMMIT,
        )
        .await;
    let failure = match result {
        Ok(out) if out.exit_code == Some(0) => None,
        Ok(out) => Some(classify_commit_failure(&out, hooks_present(ctx).await)),
        Err(e) => Some(e),
    };
    if let Some(error) = failure {
        if let Err(undo) = run_add(ctx, &untracked, true).await {
            tracing::warn!(target: "git_ops", "提交失败后撤回暂存失败: {}", undo.message);
        }
        return Err(error);
    }
    Ok(GitCommitResponse {
        commit: rev(ctx, false).await,
        short: rev(ctx, true).await,
        branch: current_branch(ctx).await,
    })
}
