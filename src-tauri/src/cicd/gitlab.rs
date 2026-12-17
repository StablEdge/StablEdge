//! GitLab CI REST 映射：pipeline、任务、trace、产物、新建 pipeline、手动任务、取消、重试。

use reqwest::Method;
use serde_json::{json, Value};

use super::codes;
use super::constants as c;
use super::github::not_found_or_ok;
use super::normalize::gitlab_state;
use super::types::{CicdArtifact, CicdJob, CicdRun};
use crate::forge::api::{array, opt_str, u64_field};
use crate::forge::client::{platform_message, ForgeClient};
use crate::forge::types::{ForgeError, ForgeResult};

const PIPELINES_T: &str = "/projects/{project}/pipelines";
const PIPELINE_T: &str = "/projects/{project}/pipelines/{pid}";
const JOBS_T: &str = "/projects/{project}/pipelines/{pid}/jobs";
const CREATE_T: &str = "/projects/{project}/pipeline";
const CANCEL_T: &str = "/projects/{project}/pipelines/{pid}/cancel";
const RETRY_T: &str = "/projects/{project}/pipelines/{pid}/retry";
const PLAY_T: &str = "/projects/{project}/jobs/{jid}/play";
pub const TRACE_T: &str = "/projects/{project}/jobs/{jid}/trace";
pub const ARTIFACTS_T: &str = "/projects/{project}/jobs/{jid}/artifacts";

/// GitLab 默认的 CI 配置路径（项目可在设置里改，暂不读取）。
const DEFAULT_CONFIG_PATH: &str = ".gitlab-ci.yml";
/// pipeline 没有 `name` 时的展示名。
const PIPELINE_FALLBACK_NAME: &str = "pipeline";
/// 只有这些状态码表示「参数 / 变量被拒绝」。
const STATUS_BAD_REQUEST: u16 = 400;
const STATUS_UNPROCESSABLE: u16 = 422;

pub fn encode(path: &str) -> String {
    urlencoding::encode(path).into_owned()
}

pub fn parse_pipeline(body: &Value) -> ForgeResult<CicdRun> {
    Ok(CicdRun {
        id: u64_field(body, "id")?.to_string(),
        number: body.get("iid").and_then(Value::as_u64),
        name: opt_str(body, "name").unwrap_or_else(|| PIPELINE_FALLBACK_NAME.into()),
        config_path: Some(DEFAULT_CONFIG_PATH.into()),
        branch: opt_str(body, "ref"),
        commit: opt_str(body, "sha").unwrap_or_default(),
        event: opt_str(body, "source"),
        state: gitlab_state(&opt_str(body, "status").unwrap_or_default()),
        web_url: opt_str(body, "web_url"),
        created_at: opt_str(body, "created_at"),
        updated_at: opt_str(body, "updated_at"),
        attempt: None,
    })
}

pub fn parse_job(body: &Value) -> ForgeResult<CicdJob> {
    let status = opt_str(body, "status").unwrap_or_default();
    Ok(CicdJob {
        id: u64_field(body, "id")?.to_string(),
        name: opt_str(body, "name").unwrap_or_default(),
        stage: opt_str(body, "stage"),
        state: gitlab_state(&status),
        web_url: opt_str(body, "web_url"),
        started_at: opt_str(body, "started_at"),
        completed_at: opt_str(body, "finished_at"),
        runner_labels: array(body.get("tag_list").unwrap_or(&Value::Null))
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        steps: Vec::new(),
        playable: status == "manual",
    })
}

/// 任务归档产物（`artifacts_file`）→ 统一产物；没有归档的任务不产出。
pub fn job_artifact(job: &Value) -> Option<CicdArtifact> {
    let file = job.get("artifacts_file")?;
    let filename = opt_str(file, "filename")?;
    let id = job.get("id").and_then(Value::as_u64)?.to_string();
    let job_name = opt_str(job, "name").unwrap_or_default();
    Some(CicdArtifact {
        name: format!("{job_name} · {filename}"),
        size_bytes: file.get("size").and_then(Value::as_u64),
        expired: false,
        job_id: Some(id.clone()),
        id,
    })
}

fn parse_pipelines(body: &Value) -> ForgeResult<Vec<CicdRun>> {
    array(body).iter().map(parse_pipeline).collect()
}

pub async fn runs_for_commit(
    client: &ForgeClient,
    repo: &str,
    sha: &str,
) -> ForgeResult<Vec<CicdRun>> {
    let path = format!("/projects/{}/pipelines", encode(repo));
    let query = [("sha", sha), ("per_page", c::PAGE_SIZE)];
    parse_pipelines(&client.get(PIPELINES_T, &path, &query).await?.ok()?.body)
}

pub async fn recent_runs(
    client: &ForgeClient,
    repo: &str,
    branch: Option<&str>,
) -> ForgeResult<Vec<CicdRun>> {
    let path = format!("/projects/{}/pipelines", encode(repo));
    let mut query = vec![("per_page", c::PAGE_SIZE)];
    if let Some(branch) = branch {
        query.push(("ref", branch));
    }
    parse_pipelines(&client.get(PIPELINES_T, &path, &query).await?.ok()?.body)
}

pub async fn run(client: &ForgeClient, repo: &str, pid: &str) -> ForgeResult<CicdRun> {
    let path = format!("/projects/{}/pipelines/{pid}", encode(repo));
    parse_pipeline(&not_found_or_ok(client.get(PIPELINE_T, &path, &[]).await?)?.body)
}

/// 任务原始列表（同时用于产物）。
pub async fn raw_jobs(client: &ForgeClient, repo: &str, pid: &str) -> ForgeResult<Value> {
    let path = format!("/projects/{}/pipelines/{pid}/jobs", encode(repo));
    let query = [("per_page", c::JOBS_PAGE_SIZE)];
    Ok(not_found_or_ok(client.get(JOBS_T, &path, &query).await?)?.body)
}

pub fn jobs_from(raw: &Value) -> ForgeResult<Vec<CicdJob>> {
    array(raw).iter().map(parse_job).collect()
}

pub fn artifacts_from(raw: &Value) -> Vec<CicdArtifact> {
    array(raw).iter().filter_map(job_artifact).collect()
}

async fn post(client: &ForgeClient, template: &str, path: &str) -> ForgeResult<Value> {
    Ok(not_found_or_ok(client.send(Method::POST, template, path, &[], None).await?)?.body)
}

pub async fn cancel(client: &ForgeClient, repo: &str, pid: &str) -> ForgeResult<()> {
    let path = format!("/projects/{}/pipelines/{pid}/cancel", encode(repo));
    post(client, CANCEL_T, &path).await.map(|_| ())
}

pub async fn retry(client: &ForgeClient, repo: &str, pid: &str) -> ForgeResult<()> {
    let path = format!("/projects/{}/pipelines/{pid}/retry", encode(repo));
    post(client, RETRY_T, &path).await.map(|_| ())
}

pub async fn play(client: &ForgeClient, repo: &str, jid: &str) -> ForgeResult<()> {
    let path = format!("/projects/{}/jobs/{jid}/play", encode(repo));
    post(client, PLAY_T, &path).await.map(|_| ())
}

/// 新建 pipeline：参数作为变量传入（声明了 `spec:inputs` 的同时作为 inputs 传）。
pub async fn create(
    client: &ForgeClient,
    repo: &str,
    branch: &str,
    variables: &[(String, String)],
    use_inputs: bool,
) -> ForgeResult<CicdRun> {
    let path = format!("/projects/{}/pipeline", encode(repo));
    let body = create_body(branch, variables, use_inputs);
    let response = client
        .send(Method::POST, CREATE_T, &path, &[], Some(&body))
        .await?;
    if [STATUS_BAD_REQUEST, STATUS_UNPROCESSABLE].contains(&response.status)
        && !variables.is_empty()
    {
        return Err(ForgeError::new(
            codes::INPUTS_REJECTED,
            format!(
                "平台拒绝了这次运行的参数（项目可能限制了谁可以传变量）：{}",
                platform_message(&response.body)
            ),
        ));
    }
    parse_pipeline(&not_found_or_ok(response)?.body)
}

pub fn create_body(branch: &str, variables: &[(String, String)], use_inputs: bool) -> Value {
    if use_inputs {
        let inputs: serde_json::Map<String, Value> = variables
            .iter()
            .map(|(k, v)| (k.clone(), Value::String(v.clone())))
            .collect();
        return json!({ "ref": branch, "inputs": inputs });
    }
    let vars: Vec<Value> = variables
        .iter()
        .map(|(k, v)| json!({ "key": k, "value": v }))
        .collect();
    json!({ "ref": branch, "variables": vars })
}
