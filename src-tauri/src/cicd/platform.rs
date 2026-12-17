//! 平台无关的 CI/CD 入口：按平台分派到 `github` / `gitlab`，并做入参校验。

use std::path::Path;

use serde_json::Value;

use super::codes;
use super::constants as c;
use super::types::{CicdArtifact, CicdRun, CicdRunDetail};
use super::{github, gitlab, transfer};
use crate::forge::api::{validate_branch, validate_commit, validate_repo_path, ForgeApi};
use crate::forge::types::{ForgeError, ForgePlatform, ForgeResult};

/// 绑定到某个平台仓库的 CI/CD API。
pub struct CicdApi {
    pub api: ForgeApi,
    pub repo: String,
}

fn unsupported() -> ForgeError {
    ForgeError::new(codes::NOT_AVAILABLE, "该平台暂不提供 CI/CD 接口".into())
}

/// 平台 ID 只能是数字（防止拼进路径的内容越界）。
pub fn validate_id(id: &str) -> ForgeResult<()> {
    (!id.is_empty() && id.len() <= c::ID_MAX_LEN && id.chars().all(|ch| ch.is_ascii_digit()))
        .then_some(())
        .ok_or_else(|| ForgeError::new(crate::forge::codes::INVALID_INPUT, "ID 不合法".into()))
}

/// workflow 标识：文件名（不含路径分隔符与 `..`）。
pub fn validate_workflow_id(id: &str) -> ForgeResult<()> {
    let ok = !id.is_empty()
        && !id.contains(['/', '\\'])
        && !id.contains("..")
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || "._- ".contains(ch));
    ok.then_some(()).ok_or_else(|| {
        ForgeError::new(
            crate::forge::codes::INVALID_INPUT,
            "workflow 标识不合法".into(),
        )
    })
}

impl CicdApi {
    pub fn new(api: ForgeApi, repo: String) -> ForgeResult<Self> {
        validate_repo_path(&repo)?;
        Ok(Self { api, repo })
    }

    pub fn platform(&self) -> ForgePlatform {
        self.api.platform
    }

    pub async fn runs_for_commit(&self, sha: &str) -> ForgeResult<Vec<CicdRun>> {
        validate_commit(sha)?;
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => github::runs_for_commit(client, &self.repo, sha).await,
            ForgePlatform::Gitlab => gitlab::runs_for_commit(client, &self.repo, sha).await,
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    pub async fn recent_runs(&self, branch: Option<&str>) -> ForgeResult<Vec<CicdRun>> {
        if let Some(branch) = branch {
            validate_branch(branch)?;
        }
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => github::recent_runs(client, &self.repo, branch).await,
            ForgePlatform::Gitlab => gitlab::recent_runs(client, &self.repo, branch).await,
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    pub async fn run(&self, id: &str) -> ForgeResult<CicdRun> {
        validate_id(id)?;
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => github::run(client, &self.repo, id).await,
            ForgePlatform::Gitlab => gitlab::run(client, &self.repo, id).await,
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    pub async fn detail(&self, id: &str) -> ForgeResult<CicdRunDetail> {
        let run = self.run(id).await?;
        let client = &self.api.client;
        let (jobs, artifacts) = match self.platform() {
            ForgePlatform::Github => (
                github::jobs(client, &self.repo, id).await?,
                github::artifacts(client, &self.repo, id).await?,
            ),
            ForgePlatform::Gitlab => {
                let raw = gitlab::raw_jobs(client, &self.repo, id).await?;
                (gitlab::jobs_from(&raw)?, gitlab::artifacts_from(&raw))
            }
            ForgePlatform::Gitee => return Err(unsupported()),
        };
        Ok(CicdRunDetail {
            run,
            jobs,
            artifacts,
        })
    }

    pub async fn cancel(&self, id: &str) -> ForgeResult<()> {
        validate_id(id)?;
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => github::cancel(client, &self.repo, id).await,
            ForgePlatform::Gitlab => gitlab::cancel(client, &self.repo, id).await,
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    /// 只重跑失败的任务。
    pub async fn retry_failed(&self, id: &str) -> ForgeResult<()> {
        validate_id(id)?;
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => github::rerun_failed(client, &self.repo, id).await,
            ForgePlatform::Gitlab => gitlab::retry(client, &self.repo, id).await,
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    /// GitLab 手动任务。
    pub async fn play_job(&self, job_id: &str) -> ForgeResult<()> {
        validate_id(job_id)?;
        match self.platform() {
            ForgePlatform::Gitlab => gitlab::play(&self.api.client, &self.repo, job_id).await,
            _ => Err(unsupported()),
        }
    }

    /// 任务日志尾部（已清除令牌原文；进一步脱敏见 `logs.rs`）。
    pub async fn job_log_tail(&self, job_id: &str) -> ForgeResult<(String, bool)> {
        validate_id(job_id)?;
        let (template, path) = match self.platform() {
            ForgePlatform::Github => (
                github::JOB_LOGS_T,
                format!("/repos/{}/actions/jobs/{job_id}/logs", self.repo),
            ),
            ForgePlatform::Gitlab => (
                gitlab::TRACE_T,
                format!(
                    "/projects/{}/jobs/{job_id}/trace",
                    gitlab::encode(&self.repo)
                ),
            ),
            ForgePlatform::Gitee => return Err(unsupported()),
        };
        transfer::fetch_text_tail(&self.api.client, template, &path, c::LOG_FETCH_MAX_BYTES).await
    }

    /// 下载产物到 `dest`（GitHub 为 zip；GitLab 为任务归档 zip）。
    pub async fn download_artifact(
        &self,
        artifact: &CicdArtifact,
        dest: &Path,
        on_progress: impl FnMut(u64, Option<u64>),
    ) -> ForgeResult<u64> {
        validate_id(&artifact.id)?;
        let (template, path) = match self.platform() {
            ForgePlatform::Github => (
                github::ARTIFACT_ZIP_T,
                format!("/repos/{}/actions/artifacts/{}/zip", self.repo, artifact.id),
            ),
            ForgePlatform::Gitlab => (
                gitlab::ARTIFACTS_T,
                format!(
                    "/projects/{}/jobs/{}/artifacts",
                    gitlab::encode(&self.repo),
                    artifact.id
                ),
            ),
            ForgePlatform::Gitee => return Err(unsupported()),
        };
        transfer::download_to(&self.api.client, template, &path, dest, on_progress).await
    }

    /// 手动运行。GitHub 返回 `None`（需要随后匹配 run）；GitLab 直接返回 pipeline。
    pub async fn dispatch(
        &self,
        workflow_id: &str,
        branch: &str,
        inputs: &[(String, String)],
        use_inputs: bool,
    ) -> ForgeResult<Option<CicdRun>> {
        validate_branch(branch)?;
        let client = &self.api.client;
        match self.platform() {
            ForgePlatform::Github => {
                validate_workflow_id(workflow_id)?;
                let map: serde_json::Map<String, Value> = inputs
                    .iter()
                    .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                    .collect();
                github::dispatch(client, &self.repo, workflow_id, branch, &map).await?;
                Ok(None)
            }
            ForgePlatform::Gitlab => {
                let run = gitlab::create(client, &self.repo, branch, inputs, use_inputs).await?;
                Ok(Some(run))
            }
            ForgePlatform::Gitee => Err(unsupported()),
        }
    }

    /// GitHub：按触发时间匹配手动运行。
    pub async fn find_dispatched(
        &self,
        workflow_id: &str,
        branch: &str,
        since_rfc3339: &str,
        exclude: &[String],
    ) -> ForgeResult<Option<CicdRun>> {
        validate_workflow_id(workflow_id)?;
        validate_branch(branch)?;
        github::find_dispatched(
            &self.api.client,
            &self.repo,
            workflow_id,
            branch,
            since_rfc3339,
            exclude,
        )
        .await
    }
}
