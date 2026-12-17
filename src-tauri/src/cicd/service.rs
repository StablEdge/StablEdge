//! 只读用例（命令层与 Agent 路由共用）：项目对齐、项目设置、任务列表、运行、日志片段。

use std::path::Path;

use super::localgit;
use super::logs;
use super::resolve::{self, Resolved};
use super::store::CicdStore;
use super::types::{
    CicdBinding, CicdCommitStatus, CicdLogExcerpt, CicdProject, CicdRun, CicdRunDetail,
    CicdWorkflow,
};
use super::workflows;
use super::{codes, constants as c};
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeError, ForgeResult};

/// 用例上下文：账号存储（令牌）+ cicd 存储域。
pub struct Ctx {
    pub accounts: AccountStore,
    pub store: CicdStore,
}

fn root_key(repo_root: &Path) -> String {
    repo_root.to_string_lossy().to_string()
}

pub async fn project(ctx: &Ctx, repo_root: &Path) -> ForgeResult<CicdProject> {
    super::tracker::wake();
    Ok(resolve::resolve(&ctx.accounts, &ctx.store, repo_root)
        .await?
        .project)
}

/// 项目设置：选远端 / 选账号（传 `None` 表示恢复自动）。
pub async fn set_binding(
    ctx: &Ctx,
    repo_root: &Path,
    remote: Option<String>,
    account_key: Option<String>,
) -> ForgeResult<CicdProject> {
    let remote_url = {
        let owned = localgit::envs(repo_root).await?;
        let envs: Vec<(&str, &str)> = owned
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let remotes = crate::git_status::remotes::load_remotes(repo_root, &envs).await;
        remote
            .as_deref()
            .and_then(|name| remotes.iter().find(|r| r.name == name))
            .map(|r| r.display_url.clone())
    };
    ctx.store.update_binding(&root_key(repo_root), |b| {
        b.remote = remote;
        b.account_key = account_key;
        b.remote_url = remote_url;
    })?;
    project(ctx, repo_root).await
}

/// 置顶 / 别名。
pub fn set_pin(
    ctx: &Ctx,
    repo_root: &Path,
    workflow_id: &str,
    pinned: bool,
    alias: Option<String>,
) -> ForgeResult<CicdBinding> {
    ctx.store.update_binding(&root_key(repo_root), |b| {
        b.pinned.retain(|id| id != workflow_id);
        if pinned {
            b.pinned.push(workflow_id.to_string());
        }
        match alias
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty())
        {
            Some(alias) => {
                b.aliases.insert(workflow_id.to_string(), alias);
            }
            None => {
                b.aliases.remove(workflow_id);
            }
        }
    })
}

pub async fn ready(
    ctx: &Ctx,
    repo_root: &Path,
) -> ForgeResult<(Resolved, super::platform::CicdApi)> {
    let resolved = resolve::resolve(&ctx.accounts, &ctx.store, repo_root).await?;
    let api = resolve::api(&ctx.accounts, &resolved).await?;
    Ok((resolved, api))
}

/// 本地 CI 配置列表（置顶在前），并标出与远端版本不同的文件。
pub async fn workflows(ctx: &Ctx, repo_root: &Path) -> ForgeResult<Vec<CicdWorkflow>> {
    let resolved = resolve::resolve(&ctx.accounts, &ctx.store, repo_root).await?;
    let Some(platform) = resolved.project.platform else {
        return Ok(Vec::new());
    };
    let paths = workflows::discover(repo_root, platform);
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let head = localgit::head(repo_root).await?;
    let specs: Vec<&str> = paths.iter().map(String::as_str).collect();
    let modified =
        localgit::modified_against_upstream(repo_root, head.tracking.upstream.as_deref(), &specs)
            .await?;
    let binding = ctx.store.binding(&root_key(repo_root))?;
    let mut list: Vec<CicdWorkflow> = paths
        .iter()
        .map(|rel| {
            let mut wf = workflows::load(repo_root, rel, platform);
            wf.locally_modified = modified.contains(rel);
            wf.pinned = binding.pinned.contains(&wf.id);
            wf.alias = binding.aliases.get(&wf.id).cloned();
            wf
        })
        .collect();
    list.sort_by_key(|wf| !wf.pinned);
    Ok(list)
}

pub async fn commit_runs(
    ctx: &Ctx,
    repo_root: &Path,
    commit: &str,
) -> ForgeResult<CicdCommitStatus> {
    let (_, api) = ready(ctx, repo_root).await?;
    let runs = api.runs_for_commit(commit).await?;
    Ok(CicdCommitStatus {
        commit: commit.to_string(),
        overall: super::normalize::worst(runs.iter().map(|r| r.state)),
        runs,
    })
}

pub async fn recent_runs(
    ctx: &Ctx,
    repo_root: &Path,
    branch: Option<&str>,
) -> ForgeResult<Vec<CicdRun>> {
    let (_, api) = ready(ctx, repo_root).await?;
    api.recent_runs(branch).await
}

pub async fn run_detail(ctx: &Ctx, repo_root: &Path, run_id: &str) -> ForgeResult<CicdRunDetail> {
    let (_, api) = ready(ctx, repo_root).await?;
    api.detail(run_id).await
}

/// 失败任务的日志片段：清理 → 脱敏 → 片段 → 对齐本地文件。`max_bytes` 不超过尾部上限。
pub async fn log_excerpt(
    ctx: &Ctx,
    repo_root: &Path,
    run_id: &str,
    job_id: &str,
    max_bytes: usize,
) -> ForgeResult<CicdLogExcerpt> {
    let (_, api) = ready(ctx, repo_root).await?;
    let detail = api.detail(run_id).await?;
    let job = detail
        .jobs
        .iter()
        .find(|j| j.id == job_id)
        .ok_or_else(|| ForgeError::new(codes::NOT_FOUND, "运行里没有这个任务".into()))?;
    let (raw, fetched_truncated) = api.job_log_tail(job_id).await?;
    let cleaned = logs::redact(&logs::clean(&raw));
    let (text, cut) = logs::excerpt(&cleaned, max_bytes.min(c::LOG_TAIL_BYTES));
    Ok(CicdLogExcerpt {
        job_id: job.id.clone(),
        job_name: job.name.clone(),
        step: logs::failed_step(job),
        file_refs: logs::file_refs(&text, repo_root),
        text,
        truncated: cut || fetched_truncated,
    })
}
