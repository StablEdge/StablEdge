//! GitHub Actions REST 映射：运行、任务 / 步骤、日志、产物、触发、取消、重跑失败任务。

use reqwest::Method;
use serde_json::{json, Value};

use super::codes;
use super::constants as c;
use super::normalize::github_state;
use super::types::{CicdArtifact, CicdJob, CicdRun, CicdStep};
use crate::forge::api::{array, opt_str, u64_field};
use crate::forge::client::{status_error, ForgeClient};
use crate::forge::types::{ForgeError, ForgeResult};

const RUNS_T: &str = "/repos/{repo}/actions/runs";
const RUN_T: &str = "/repos/{repo}/actions/runs/{run}";
const JOBS_T: &str = "/repos/{repo}/actions/runs/{run}/jobs";
const ARTIFACTS_T: &str = "/repos/{repo}/actions/runs/{run}/artifacts";
const CANCEL_T: &str = "/repos/{repo}/actions/runs/{run}/cancel";
const RERUN_FAILED_T: &str = "/repos/{repo}/actions/runs/{run}/rerun-failed-jobs";
const DISPATCH_T: &str = "/repos/{repo}/actions/workflows/{wf}/dispatches";
const WORKFLOW_RUNS_T: &str = "/repos/{repo}/actions/workflows/{wf}/runs";
pub const JOB_LOGS_T: &str = "/repos/{repo}/actions/jobs/{job}/logs";
pub const ARTIFACT_ZIP_T: &str = "/repos/{repo}/actions/artifacts/{id}/zip";

const EVENT_DISPATCH: &str = "workflow_dispatch";
const CREATED_SINCE_PREFIX: &str = ">=";

fn id_string(body: &Value, key: &str) -> ForgeResult<String> {
    Ok(u64_field(body, key)?.to_string())
}

pub fn parse_run(body: &Value) -> ForgeResult<CicdRun> {
    Ok(CicdRun {
        id: id_string(body, "id")?,
        number: body.get("run_number").and_then(Value::as_u64),
        name: opt_str(body, "name").unwrap_or_default(),
        config_path: opt_str(body, "path").map(|p| strip_ref(&p).to_string()),
        branch: opt_str(body, "head_branch"),
        commit: opt_str(body, "head_sha").unwrap_or_default(),
        event: opt_str(body, "event"),
        state: github_state(
            &opt_str(body, "status").unwrap_or_default(),
            body.get("conclusion").and_then(Value::as_str),
        ),
        web_url: opt_str(body, "html_url"),
        created_at: opt_str(body, "created_at"),
        updated_at: opt_str(body, "updated_at"),
        attempt: body
            .get("run_attempt")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok()),
    })
}

/// 动态 workflow 的 `path` 形如 `.github/workflows/x.yml@refs/heads/main`。
fn strip_ref(path: &str) -> &str {
    path.split('@').next().unwrap_or(path)
}

fn parse_step(body: &Value) -> CicdStep {
    CicdStep {
        number: body
            .get("number")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or_default(),
        name: opt_str(body, "name").unwrap_or_default(),
        state: github_state(
            &opt_str(body, "status").unwrap_or_default(),
            body.get("conclusion").and_then(Value::as_str),
        ),
        started_at: opt_str(body, "started_at"),
        completed_at: opt_str(body, "completed_at"),
    }
}

pub fn parse_job(body: &Value) -> ForgeResult<CicdJob> {
    let labels = array(body.get("labels").unwrap_or(&Value::Null))
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    Ok(CicdJob {
        id: id_string(body, "id")?,
        name: opt_str(body, "name").unwrap_or_default(),
        stage: None,
        state: github_state(
            &opt_str(body, "status").unwrap_or_default(),
            body.get("conclusion").and_then(Value::as_str),
        ),
        web_url: opt_str(body, "html_url"),
        started_at: opt_str(body, "started_at"),
        completed_at: opt_str(body, "completed_at"),
        runner_labels: labels,
        steps: array(body.get("steps").unwrap_or(&Value::Null))
            .iter()
            .map(parse_step)
            .collect(),
        playable: false,
    })
}

pub fn parse_artifact(body: &Value) -> ForgeResult<CicdArtifact> {
    Ok(CicdArtifact {
        id: id_string(body, "id")?,
        name: opt_str(body, "name").unwrap_or_default(),
        size_bytes: body.get("size_in_bytes").and_then(Value::as_u64),
        expired: body
            .get("expired")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        job_id: None,
    })
}

fn parse_runs(body: &Value) -> ForgeResult<Vec<CicdRun>> {
    array(body.get("workflow_runs").unwrap_or(&Value::Null))
        .iter()
        .map(parse_run)
        .collect()
}

/// 某提交触发的运行。
pub async fn runs_for_commit(
    client: &ForgeClient,
    repo: &str,
    sha: &str,
) -> ForgeResult<Vec<CicdRun>> {
    let path = format!("/repos/{repo}/actions/runs");
    let query = [("head_sha", sha), ("per_page", c::PAGE_SIZE)];
    parse_runs(&client.get(RUNS_T, &path, &query).await?.ok()?.body)
}

/// 最近的运行（可按分支过滤）。
pub async fn recent_runs(
    client: &ForgeClient,
    repo: &str,
    branch: Option<&str>,
) -> ForgeResult<Vec<CicdRun>> {
    let path = format!("/repos/{repo}/actions/runs");
    let mut query = vec![("per_page", c::PAGE_SIZE)];
    if let Some(branch) = branch {
        query.push(("branch", branch));
    }
    parse_runs(&client.get(RUNS_T, &path, &query).await?.ok()?.body)
}

pub async fn run(client: &ForgeClient, repo: &str, run: &str) -> ForgeResult<CicdRun> {
    let path = format!("/repos/{repo}/actions/runs/{run}");
    let response = client.get(RUN_T, &path, &[]).await?;
    parse_run(&not_found_or_ok(response)?.body)
}

pub async fn jobs(client: &ForgeClient, repo: &str, run: &str) -> ForgeResult<Vec<CicdJob>> {
    let path = format!("/repos/{repo}/actions/runs/{run}/jobs");
    let query = [("per_page", c::JOBS_PAGE_SIZE)];
    let body = client.get(JOBS_T, &path, &query).await?.ok()?.body;
    array(body.get("jobs").unwrap_or(&Value::Null))
        .iter()
        .map(parse_job)
        .collect()
}

pub async fn artifacts(
    client: &ForgeClient,
    repo: &str,
    run: &str,
) -> ForgeResult<Vec<CicdArtifact>> {
    let path = format!("/repos/{repo}/actions/runs/{run}/artifacts");
    let query = [("per_page", c::JOBS_PAGE_SIZE)];
    let body = client.get(ARTIFACTS_T, &path, &query).await?.ok()?.body;
    array(body.get("artifacts").unwrap_or(&Value::Null))
        .iter()
        .map(parse_artifact)
        .collect()
}

pub async fn cancel(client: &ForgeClient, repo: &str, run: &str) -> ForgeResult<()> {
    let path = format!("/repos/{repo}/actions/runs/{run}/cancel");
    let response = client
        .send(Method::POST, CANCEL_T, &path, &[], None)
        .await?;
    not_found_or_ok(response).map(|_| ())
}

pub async fn rerun_failed(client: &ForgeClient, repo: &str, run: &str) -> ForgeResult<()> {
    let path = format!("/repos/{repo}/actions/runs/{run}/rerun-failed-jobs");
    let response = client
        .send(Method::POST, RERUN_FAILED_T, &path, &[], None)
        .await?;
    not_found_or_ok(response).map(|_| ())
}

/// 触发 workflow_dispatch。接口不返回 run ID，由 [`find_dispatched`] 匹配。
pub async fn dispatch(
    client: &ForgeClient,
    repo: &str,
    workflow: &str,
    branch: &str,
    inputs: &serde_json::Map<String, Value>,
) -> ForgeResult<()> {
    let path = format!("/repos/{repo}/actions/workflows/{workflow}/dispatches");
    let body = json!({ "ref": branch, "inputs": inputs });
    let response = client
        .send(Method::POST, DISPATCH_T, &path, &[], Some(&body))
        .await?;
    if response.status == crate::forge::constants::STATUS_UNPROCESSABLE {
        return Err(ForgeError::new(
            codes::INPUTS_REJECTED,
            format!(
                "平台拒绝了这次触发：{}",
                crate::forge::client::platform_message(&response.body)
            ),
        ));
    }
    not_found_or_ok(response).map(|_| ())
}

/// 在触发时间之后、同 workflow 同分支的手动运行里，取最早一条且不在 `exclude` 中的。
pub async fn find_dispatched(
    client: &ForgeClient,
    repo: &str,
    workflow: &str,
    branch: &str,
    since_rfc3339: &str,
    exclude: &[String],
) -> ForgeResult<Option<CicdRun>> {
    let path = format!("/repos/{repo}/actions/workflows/{workflow}/runs");
    let created = format!("{CREATED_SINCE_PREFIX}{since_rfc3339}");
    let query = [
        ("event", EVENT_DISPATCH),
        ("branch", branch),
        ("created", created.as_str()),
        ("per_page", c::PAGE_SIZE),
    ];
    let runs = parse_runs(&client.get(WORKFLOW_RUNS_T, &path, &query).await?.ok()?.body)?;
    Ok(pick_dispatched(runs, exclude))
}

/// 平台按创建时间倒序返回；取最早的未被认领的一条，避免连续触发两次时串号。
pub fn pick_dispatched(runs: Vec<CicdRun>, exclude: &[String]) -> Option<CicdRun> {
    runs.into_iter()
        .filter(|r| !exclude.contains(&r.id))
        .min_by(|a, b| a.created_at.cmp(&b.created_at))
}

/// 404 → `CICD_NOT_FOUND`；其余非 2xx 走通用映射。
pub fn not_found_or_ok(
    response: crate::forge::client::ApiResponse,
) -> ForgeResult<crate::forge::client::ApiResponse> {
    if response.status == STATUS_NOT_FOUND {
        return Err(ForgeError::new(
            codes::NOT_FOUND,
            "平台上找不到该运行或 workflow".into(),
        ));
    }
    if response.is_success() {
        return Ok(response);
    }
    Err(status_error(response.status, &response.body))
}

pub const STATUS_NOT_FOUND: u16 = 404;
