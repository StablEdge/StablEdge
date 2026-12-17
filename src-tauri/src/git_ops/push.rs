//! 推送（§4.4、§6.2）：推送当前分支到上游、发布新分支、单地址重试、推送到所有远端。
//!
//! - 推送前先 fetch 上游所在远端；已经落后时返回 [`codes::BEHIND_UPSTREAM`]（先拉取），
//!   不发起注定被拒绝的推送；
//! - 不提供强制推送；被拒绝时按地址返回 `PUSH_REJECTED` / `PROTECTED_BRANCH`；
//! - 多推送地址用 `--porcelain` 按 `To <url>` 分段逐地址报告，部分失败返回 `partial`；
//!   单地址重试对原始地址执行一次 `git push <url> <refspec>`。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;
use crate::git_status::remotes::{load_tracking, GitTracking};

use super::auth_env::RepoCtx;
use super::constants::NETWORK_TIMEOUT;
use super::push_constants as pc;
use super::push_report::{per_url_results, push_code, GitPushUrlResult};
use super::push_urls::{effective_push_urls, find_raw_push_url, remote_names, require_remote};
use super::switch::current_branch;
use super::sync_constants as sc;
use super::{codes, op_state};

/// `git_push` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushRequest {
    /// 发布分支时选的远端；有上游时忽略（推往上游所在远端）。
    pub remote: Option<String>,
    /// 当前分支没有上游时发布（`push --set-upstream`）。
    pub set_upstream: bool,
    /// 只重试这一个推送地址（展示形式，来自上次结果）。
    pub url: Option<String>,
}

/// 整体结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PushOutcome {
    /// 所有地址都成功。
    Ok,
    /// 部分地址失败（逐地址结果见 `results`）。
    Partial,
}

/// `git_push` 响应。全部地址失败时改为返回错误（取第一个地址的错误码）。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResponse {
    pub remote: String,
    pub branch: String,
    pub remote_branch: String,
    /// 本次推送的提交数（推送前领先上游的数量；发布新分支时为 0）。
    pub commits: u32,
    pub outcome: PushOutcome,
    pub results: Vec<GitPushUrlResult>,
    pub tracking: GitTracking,
}

/// 「推送到所有远端」里单个远端的结果。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushRemoteResult {
    pub remote: String,
    pub results: Vec<GitPushUrlResult>,
}

/// `git_push_all` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushAllResponse {
    pub branch: String,
    pub remotes: Vec<GitPushRemoteResult>,
}

/// 上游所在远端与远端分支名（`%(upstream:remotename)` / `%(upstream:remoteref)`）。
async fn upstream_target(ctx: &RepoCtx, branch: &str) -> Option<(String, String)> {
    let reference = format!("{}{branch}", sc::REFS_HEADS_PREFIX);
    let args = [
        sc::ARG_FOR_EACH_REF,
        pc::UPSTREAM_TARGET_FORMAT,
        reference.as_str(),
    ];
    let out = ctx
        .run(
            &args,
            DEFAULT_TIMEOUT,
            codes::PUSH_FAILED,
            sc::ARG_FOR_EACH_REF,
        )
        .await
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let (remote, merge_ref) = text.trim().split_once('\0')?;
    let remote_branch = merge_ref.strip_prefix(pc::REFS_HEADS_PREFIX)?;
    (!remote.is_empty() && !remote_branch.is_empty())
        .then(|| (remote.to_string(), remote_branch.to_string()))
}

async fn branch_or_err(ctx: &RepoCtx) -> Result<String, GitStatusError> {
    current_branch(ctx).await.ok_or_else(|| {
        GitStatusError::new(
            codes::INVALID_REF,
            "当前不在任何分支上（游离 HEAD），不能推送".to_string(),
        )
    })
}

fn refspec(branch: &str, remote_branch: &str) -> String {
    format!(
        "{}{branch}:{}{remote_branch}",
        pc::REFS_HEADS_PREFIX,
        pc::REFS_HEADS_PREFIX
    )
}

/// 执行一次 `push --porcelain`，按 `urls`（原始地址）逐个给出结果。
async fn push_once(
    ctx: &RepoCtx,
    destination: &str,
    spec: &str,
    set_upstream: bool,
    urls: &[String],
) -> Result<Vec<GitPushUrlResult>, GitStatusError> {
    let mut args = vec![pc::ARG_PUSH, pc::ARG_PORCELAIN];
    if set_upstream {
        args.push(pc::ARG_SET_UPSTREAM);
    }
    args.extend([destination, spec]);
    let out = ctx
        .run(&args, NETWORK_TIMEOUT, codes::PUSH_FAILED, pc::ARG_PUSH)
        .await?;
    Ok(per_url_results(urls, &out))
}

/// 全部失败 → 错误；部分失败 → `Partial`。
fn outcome(results: &[GitPushUrlResult]) -> Result<PushOutcome, GitStatusError> {
    match results.iter().find(|r| !r.ok) {
        None => Ok(PushOutcome::Ok),
        Some(_) if results.iter().any(|r| r.ok) => Ok(PushOutcome::Partial),
        Some(first) => {
            let code = push_code(first.code.as_deref());
            Err(GitStatusError::new(code, first.message.clone()))
        }
    }
}

async fn fetch_remote(ctx: &RepoCtx, remote: &str) -> Result<(), GitStatusError> {
    ctx.run_ok(
        &[sc::ARG_FETCH, remote],
        NETWORK_TIMEOUT,
        codes::SYNC_FAILED,
        sc::ARG_FETCH,
    )
    .await
    .map(|_| ())
}

/// 推送当前分支（含发布与单地址重试）。调用方已持锁、挂好取消信号。
pub(super) async fn push(
    ctx: &mut RepoCtx,
    request: &GitPushRequest,
) -> Result<GitPushResponse, GitStatusError> {
    op_state::ensure_idle(ctx, "推送").await?;
    let branch = branch_or_err(ctx).await?;
    let before = load_tracking(&ctx.root, &ctx.env_pairs(), Some(&branch)).await;
    let upstream = if before.upstream_gone {
        None
    } else {
        upstream_target(ctx, &branch).await
    };
    let (remote, remote_branch, publish) = match (&upstream, request.set_upstream) {
        (Some((remote, rb)), _) => (remote.clone(), rb.clone(), false),
        (None, true) => (
            choose_remote(ctx, request.remote.as_deref()).await?,
            branch.clone(),
            true,
        ),
        (None, false) => {
            return Err(GitStatusError::new(
                codes::NO_UPSTREAM,
                format!("分支 {branch} 还没有发布到远端"),
            ))
        }
    };
    ctx.enable_network().await;
    let spec = refspec(&branch, &remote_branch);
    let results = match &request.url {
        Some(shown) => {
            let raw = find_raw_push_url(ctx, &remote, shown)
                .await
                .ok_or_else(|| {
                    GitStatusError::new(codes::INVALID_URL, format!("没有这个推送地址: {shown}"))
                })?;
            push_once(ctx, &raw, &spec, false, std::slice::from_ref(&raw)).await?
        }
        None => {
            if !publish {
                fetch_remote(ctx, &remote).await?;
                let fresh = load_tracking(&ctx.root, &ctx.env_pairs(), Some(&branch)).await;
                if fresh.behind > 0 {
                    return Err(GitStatusError::new(
                        codes::BEHIND_UPSTREAM,
                        format!("远端有 {} 个新提交，请先拉取", fresh.behind),
                    ));
                }
            }
            let urls = effective_push_urls(ctx, &remote).await;
            push_once(ctx, &remote, &spec, publish, &urls).await?
        }
    };
    let outcome = outcome(&results)?;
    Ok(GitPushResponse {
        remote,
        commits: if publish { 0 } else { before.ahead },
        branch: branch.clone(),
        remote_branch,
        outcome,
        results,
        tracking: load_tracking(&ctx.root, &ctx.env_pairs(), Some(&branch)).await,
    })
}

/// 发布时的远端：请求指定 → 校验存在；否则 `origin`，没有 `origin` 时取唯一的远端。
async fn choose_remote(ctx: &RepoCtx, requested: Option<&str>) -> Result<String, GitStatusError> {
    if let Some(name) = requested {
        require_remote(ctx, name).await?;
        return Ok(name.to_string());
    }
    let names = remote_names(ctx).await;
    if names.iter().any(|n| n == pc::DEFAULT_REMOTE) {
        return Ok(pc::DEFAULT_REMOTE.to_string());
    }
    match names.as_slice() {
        [only] => Ok(only.clone()),
        [] => Err(GitStatusError::new(
            codes::NO_UPSTREAM,
            "仓库还没有远端".to_string(),
        )),
        _ => Err(GitStatusError::new(
            codes::NO_UPSTREAM,
            "仓库有多个远端，请选择发布到哪个远端".to_string(),
        )),
    }
}

/// 推送到所有远端：逐个执行并汇总（不设上游、不预先 fetch）。
pub(super) async fn push_all(ctx: &mut RepoCtx) -> Result<GitPushAllResponse, GitStatusError> {
    op_state::ensure_idle(ctx, "推送").await?;
    let branch = branch_or_err(ctx).await?;
    let upstream = upstream_target(ctx, &branch).await;
    ctx.enable_network().await;
    let mut remotes = Vec::new();
    for remote in remote_names(ctx).await {
        let remote_branch = match &upstream {
            Some((up_remote, rb)) if *up_remote == remote => rb.clone(),
            _ => branch.clone(),
        };
        let urls = effective_push_urls(ctx, &remote).await;
        let results = push_once(
            ctx,
            &remote,
            &refspec(&branch, &remote_branch),
            false,
            &urls,
        )
        .await?;
        remotes.push(GitPushRemoteResult { remote, results });
    }
    Ok(GitPushAllResponse { branch, remotes })
}
