//! Agent 工具（`/secure/cicd`，见 `security::server::routes::cicd`）的用例门面。
//!
//! 只做三件事：按 `action` 分派到 [`service`] / [`actions`]、把返回值收窄成省上下文的 JSON、
//! 给写操作计数限流。审批（运行 / 重跑 / 取消 / 下载要用户确认）在 sidecar 侧完成；
//! 这里的调用方一定已经过审批。令牌不出宿主，日志片段已脱敏。

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Value};

use super::actions::{self, DispatchInput, RunOp};
use super::codes;
use super::constants as c;
use super::localgit;
use super::service::{self, Ctx};
use super::types::{CicdRun, CicdTrackOrigin};
use crate::forge::types::{ForgeError, ForgeResult};

/// Agent 请求（`action` 字段区分）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum AgentRequest {
    Status,
    Workflows,
    Runs {
        #[serde(default)]
        branch: Option<String>,
    },
    Detail {
        run_id: String,
    },
    Logs {
        run_id: String,
        job_id: String,
    },
    Preflight {
        workflow_id: String,
        #[serde(default)]
        branch: Option<String>,
    },
    Run {
        workflow_id: String,
        #[serde(default)]
        branch: Option<String>,
        #[serde(default)]
        inputs: BTreeMap<String, String>,
        #[serde(default)]
        acknowledged: bool,
    },
    Rerun {
        run_id: String,
    },
    Cancel {
        run_id: String,
    },
    Download {
        run_id: String,
        artifact_id: String,
    },
}

impl AgentRequest {
    /// 会改变平台状态或写本机文件的操作（计入限额）。
    pub fn is_write(&self) -> bool {
        matches!(
            self,
            Self::Run { .. } | Self::Rerun { .. } | Self::Cancel { .. } | Self::Download { .. }
        )
    }
}

/// 每个对话已用的写操作次数（进程内，应用重启清零）。
static WRITES: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());

/// 占用一次写操作额度；超过上限返回 `CICD_AGENT_LIMIT_REACHED`。
pub(crate) fn reserve_in(
    used: &mut BTreeMap<String, usize>,
    thread_id: &str,
    limit: usize,
) -> ForgeResult<()> {
    let count = used.entry(thread_id.to_string()).or_insert(0);
    if *count >= limit {
        return Err(ForgeError::new(
            codes::AGENT_LIMIT_REACHED,
            format!("这个对话里的 CI/CD 写操作已达 {limit} 次上限，请让用户在界面上操作"),
        ));
    }
    *count += 1;
    Ok(())
}

/// 归还一次额度（写操作失败时调用）。
pub(crate) fn release_in(used: &mut BTreeMap<String, usize>, thread_id: &str) {
    if let Some(count) = used.get_mut(thread_id) {
        *count = count.saturating_sub(1);
    }
}

fn with_writes<T>(f: impl FnOnce(&mut BTreeMap<String, usize>) -> T) -> T {
    let mut guard = WRITES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// 运行的精简视图。
pub(crate) fn run_brief(run: &CicdRun) -> Value {
    json!({
        "id": run.id,
        "number": run.number,
        "name": run.name,
        "state": run.state,
        "branch": run.branch,
        "commit": run.commit.get(..7).unwrap_or(&run.commit),
        "event": run.event,
        "configPath": run.config_path,
        "webUrl": run.web_url,
        "updatedAt": run.updated_at,
    })
}

/// 执行一次 Agent 请求。`repo_root` 已由路由按对话绑定的项目校验过。
pub async fn handle(
    ctx: &Ctx,
    repo_root: &Path,
    thread_id: &str,
    request: AgentRequest,
) -> ForgeResult<Value> {
    if !request.is_write() {
        return read(ctx, repo_root, request).await;
    }
    with_writes(|used| reserve_in(used, thread_id, c::AGENT_RUN_LIMIT_PER_THREAD))?;
    let result = write(ctx, repo_root, thread_id, request).await;
    if result.is_err() {
        with_writes(|used| release_in(used, thread_id));
    }
    result
}

async fn read(ctx: &Ctx, repo_root: &Path, request: AgentRequest) -> ForgeResult<Value> {
    match request {
        AgentRequest::Status => status(ctx, repo_root).await,
        AgentRequest::Workflows => {
            let list = service::workflows(ctx, repo_root).await?;
            Ok(json!({ "workflows": list }))
        }
        AgentRequest::Runs { branch } => {
            let runs = service::recent_runs(ctx, repo_root, branch.as_deref()).await?;
            let brief: Vec<Value> = runs.iter().take(c::AGENT_RUNS_MAX).map(run_brief).collect();
            Ok(json!({ "runs": brief }))
        }
        AgentRequest::Detail { run_id } => {
            let detail = service::run_detail(ctx, repo_root, &run_id).await?;
            Ok(json!({
                "run": run_brief(&detail.run),
                "terminal": detail.run.state.is_terminal(),
                "jobs": detail.jobs,
                "artifacts": detail.artifacts,
            }))
        }
        AgentRequest::Logs { run_id, job_id } => {
            let excerpt =
                service::log_excerpt(ctx, repo_root, &run_id, &job_id, c::LOG_AGENT_MAX_BYTES)
                    .await?;
            Ok(json!(excerpt))
        }
        AgentRequest::Preflight {
            workflow_id,
            branch,
        } => {
            let check = actions::preflight(ctx, repo_root, &workflow_id, branch.as_deref()).await?;
            Ok(json!(check))
        }
        _ => Err(ForgeError::new(codes::NOT_FOUND, "不支持的读操作".into())),
    }
}

pub(crate) async fn status(ctx: &Ctx, repo_root: &Path) -> ForgeResult<Value> {
    let project = service::project(ctx, repo_root).await?;
    let head = localgit::head(repo_root).await?;
    let mut out = json!({
        "project": project,
        "head": {
            "branch": head.branch,
            "commit": head.commit,
            "upstream": head.tracking.upstream,
            "ahead": head.tracking.ahead,
            "behind": head.tracking.behind,
        },
    });
    if let Some(commit) = head.commit.as_deref() {
        match service::commit_runs(ctx, repo_root, commit).await {
            Ok(status) => {
                let runs: Vec<Value> = status.runs.iter().map(run_brief).collect();
                out["headRuns"] = json!({ "overall": status.overall, "runs": runs });
            }
            Err(error) => {
                out["headRunsError"] = json!({ "code": error.code, "message": error.message })
            }
        }
    }
    Ok(out)
}

async fn write(
    ctx: &Ctx,
    repo_root: &Path,
    thread_id: &str,
    request: AgentRequest,
) -> ForgeResult<Value> {
    let thread = Some(thread_id.to_string());
    let origin = CicdTrackOrigin::Agent;
    match request {
        AgentRequest::Run {
            workflow_id,
            branch,
            inputs,
            acknowledged,
        } => {
            let branch = match branch {
                Some(branch) => branch,
                None => localgit::head(repo_root).await?.branch.ok_or_else(|| {
                    ForgeError::new(
                        codes::PRECHECK_FAILED,
                        "当前处于游离 HEAD，请指定分支".into(),
                    )
                })?,
            };
            let pairs: Vec<(String, String)> = inputs.into_iter().collect();
            let input = DispatchInput {
                workflow_id: &workflow_id,
                branch: &branch,
                inputs: &pairs,
                origin,
                thread_id: thread,
                acknowledged,
            };
            let result = actions::dispatch(ctx, repo_root, input).await?;
            Ok(json!({
                "trackingKey": result.tracking_key,
                "run": result.run.as_ref().map(run_brief),
                "branch": branch,
            }))
        }
        AgentRequest::Rerun { run_id } => {
            actions::run_op(ctx, repo_root, &run_id, RunOp::RetryFailed, origin, thread).await?;
            Ok(json!({ "ok": true, "runId": run_id }))
        }
        AgentRequest::Cancel { run_id } => {
            actions::run_op(ctx, repo_root, &run_id, RunOp::Cancel, origin, thread).await?;
            Ok(json!({ "ok": true, "runId": run_id }))
        }
        AgentRequest::Download {
            run_id,
            artifact_id,
        } => {
            let path = actions::download(ctx, repo_root, &run_id, &artifact_id, |_, _| {}).await?;
            Ok(json!({ "path": path.to_string_lossy() }))
        }
        _ => Err(ForgeError::new(codes::NOT_FOUND, "不支持的写操作".into())),
    }
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;
