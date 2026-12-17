//! 会改变平台状态或写本地文件的用例：预检、手动运行、取消、重跑、手动任务、产物下载、
//! 推送后登记跟踪。

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use super::artifacts;
use super::codes;
use super::localgit;
use super::preflight::{self, PreflightInput};
use super::service::{self, Ctx};
use super::tracker::{self, TrackRequest};
use super::types::{CicdPreflight, CicdRun, CicdTrackOrigin};
use crate::forge::types::{ForgeError, ForgePlatform, ForgeResult};

/// 手动运行的结果：GitLab 立即有运行；GitHub 稍后由 tracker 匹配到并广播。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CicdDispatchResult {
    pub tracking_key: String,
    pub run: Option<CicdRun>,
}

/// 手动运行入参。
pub struct DispatchInput<'a> {
    pub workflow_id: &'a str,
    pub branch: &'a str,
    pub inputs: &'a [(String, String)],
    pub origin: CicdTrackOrigin,
    pub thread_id: Option<String>,
    /// 用户（或审批）已确认警告项。
    pub acknowledged: bool,
}

async fn local_branch(
    repo_root: &Path,
    branch: Option<&str>,
) -> ForgeResult<(localgit::LocalHead, String)> {
    let head = localgit::head(repo_root).await?;
    let branch = branch
        .map(str::to_string)
        .or_else(|| head.branch.clone())
        .ok_or_else(|| {
            ForgeError::new(
                codes::PRECHECK_FAILED,
                "当前处于游离 HEAD，请指定分支".into(),
            )
        })?;
    Ok((head, branch))
}

pub async fn preflight(
    ctx: &Ctx,
    repo_root: &Path,
    workflow_id: &str,
    branch: Option<&str>,
) -> ForgeResult<CicdPreflight> {
    let (resolved, api) = service::ready(ctx, repo_root).await?;
    let (head, branch) = local_branch(repo_root, branch).await?;
    let workflows = service::workflows(ctx, repo_root).await?;
    let workflow = workflows.iter().find(|w| w.id == workflow_id);
    let dirty = localgit::dirty_paths(repo_root, &[]).await?.len();
    let recent = api.recent_runs(Some(&branch)).await.unwrap_or_default();
    let checks = preflight::evaluate(&PreflightInput {
        head: &head,
        branch: &branch,
        dirty_count: dirty,
        workflow,
        recent: &recent,
        can_write: resolved.project.can_write,
    });
    Ok(CicdPreflight {
        branch: Some(branch),
        checks,
    })
}

pub async fn dispatch(
    ctx: &Ctx,
    repo_root: &Path,
    input: DispatchInput<'_>,
) -> ForgeResult<CicdDispatchResult> {
    let check = preflight(ctx, repo_root, input.workflow_id, Some(input.branch)).await?;
    if preflight::blocked(&check.checks) {
        return Err(ForgeError::new(
            codes::PRECHECK_FAILED,
            "运行前检查未通过".into(),
        ));
    }
    let warns = check
        .checks
        .iter()
        .any(|c| c.level == super::types::CicdPrecheckLevel::Warn);
    if warns && !input.acknowledged {
        return Err(ForgeError::new(
            codes::PRECHECK_FAILED,
            "运行前检查有需要确认的项".into(),
        ));
    }
    let workflows = service::workflows(ctx, repo_root).await?;
    let workflow = workflows
        .iter()
        .find(|w| w.id == input.workflow_id)
        .ok_or_else(|| ForgeError::new(codes::NOT_FOUND, "找不到这个任务".into()))?;
    if !workflow.dispatchable {
        return Err(ForgeError::new(
            codes::NOT_DISPATCHABLE,
            "该任务没有声明手动触发".into(),
        ));
    }
    let (resolved, api) = service::ready(ctx, repo_root).await?;
    let run = api
        .dispatch(
            input.workflow_id,
            input.branch,
            input.inputs,
            workflow.spec_inputs,
        )
        .await?;
    let head = localgit::head(repo_root).await?;
    let project = resolved.project;
    let key = tracker::track(
        &ctx.store,
        TrackRequest {
            repo_root: project.repo_root.clone(),
            platform: api.platform(),
            account_key: project.account_key.clone().unwrap_or_default(),
            repo_path: project.repo_path.clone().unwrap_or_default(),
            commit: run
                .as_ref()
                .map(|r| r.commit.clone())
                .or(head.commit)
                .unwrap_or_default(),
            branch: Some(input.branch.to_string()),
            origin: input.origin,
            thread_id: input.thread_id,
            workflow_id: (api.platform() == ForgePlatform::Github)
                .then(|| input.workflow_id.to_string()),
            run: run.clone(),
        },
    )?;
    Ok(CicdDispatchResult {
        tracking_key: key,
        run,
    })
}

/// 取消 / 重跑失败任务 / 运行手动任务之后，把这次运行重新纳入跟踪。
async fn retrack(
    ctx: &Ctx,
    repo_root: &Path,
    run_id: &str,
    origin: CicdTrackOrigin,
    thread_id: Option<String>,
) -> ForgeResult<()> {
    let (resolved, api) = service::ready(ctx, repo_root).await?;
    let run = api.run(run_id).await?;
    let project = resolved.project;
    tracker::track(
        &ctx.store,
        TrackRequest {
            repo_root: project.repo_root,
            platform: api.platform(),
            account_key: project.account_key.unwrap_or_default(),
            repo_path: project.repo_path.unwrap_or_default(),
            commit: run.commit.clone(),
            branch: run.branch.clone(),
            origin,
            thread_id,
            workflow_id: None,
            run: Some(super::types::CicdRun {
                state: super::types::CicdRunState::Queued,
                ..run
            }),
        },
    )
    .map(|_| ())
}

/// 运行状态写操作。
pub enum RunOp<'a> {
    Cancel,
    RetryFailed,
    PlayJob(&'a str),
}

pub async fn run_op(
    ctx: &Ctx,
    repo_root: &Path,
    run_id: &str,
    op: RunOp<'_>,
    origin: CicdTrackOrigin,
    thread_id: Option<String>,
) -> ForgeResult<()> {
    let (resolved, api) = service::ready(ctx, repo_root).await?;
    if !resolved.project.can_write {
        return Err(ForgeError::new(codes::READ_ONLY, "令牌只有只读权限".into()));
    }
    match op {
        RunOp::Cancel => api.cancel(run_id).await?,
        RunOp::RetryFailed => api.retry_failed(run_id).await?,
        RunOp::PlayJob(job_id) => api.play_job(job_id).await?,
    }
    retrack(ctx, repo_root, run_id, origin, thread_id).await
}

/// 推送成功后登记跟踪（前端在 StablEdge 推送成功、或发现 upstream 前移时调用）。
pub async fn track_push(
    ctx: &Ctx,
    repo_root: &Path,
    branch: &str,
    commit: &str,
) -> ForgeResult<bool> {
    let resolved = super::resolve::resolve(&ctx.accounts, &ctx.store, repo_root).await?;
    let project = resolved.project;
    let (Some(account), Some(repo_path), Some(platform)) =
        (project.account_key, project.repo_path, project.platform)
    else {
        return Ok(false);
    };
    crate::forge::api::validate_commit(commit)?;
    tracker::track(
        &ctx.store,
        TrackRequest {
            repo_root: project.repo_root,
            platform,
            account_key: account,
            repo_path,
            commit: commit.to_string(),
            branch: Some(branch.to_string()),
            origin: CicdTrackOrigin::Push,
            thread_id: None,
            workflow_id: None,
            run: None,
        },
    )?;
    Ok(true)
}

/// 下载产物到 `下载目录/StablEdge/cicd/<仓库>/<运行号>/` 并解压；返回本地路径。
pub async fn download(
    ctx: &Ctx,
    repo_root: &Path,
    run_id: &str,
    artifact_id: &str,
    on_progress: impl FnMut(u64, Option<u64>),
) -> ForgeResult<PathBuf> {
    let (resolved, api) = service::ready(ctx, repo_root).await?;
    let detail = api.detail(run_id).await?;
    let artifact = detail
        .artifacts
        .iter()
        .find(|a| a.id == artifact_id && !a.expired)
        .ok_or_else(|| ForgeError::new(codes::NOT_FOUND, "产物不存在或已过期".into()))?;
    let repo_path = resolved.project.repo_path.unwrap_or_default();
    let label = detail
        .run
        .number
        .map(|n| n.to_string())
        .unwrap_or_else(|| run_id.to_string());
    let root = artifacts::download_root()?;
    let run_dir = artifacts::run_dir(&root, &repo_path, &label);
    let zip = artifacts::zip_path(&run_dir, &artifact.name);
    api.download_artifact(artifact, &zip, on_progress).await?;
    let path = tokio::task::spawn_blocking(move || artifacts::finalize(&zip))
        .await
        .map_err(|_| ForgeError::new(codes::DOWNLOAD_FAILED, "解压产物失败".into()))?;
    artifacts::prune(&artifacts::repo_dir(&root, &repo_path), &run_dir);
    Ok(path)
}
