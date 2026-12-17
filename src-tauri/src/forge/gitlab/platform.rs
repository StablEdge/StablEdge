//! GitLab 平台联动（命名空间、建仓、合并请求、CI 状态）：图形版命令与终端桥共用，
//! 两种宿主都编（从 `forge::gitlab` 原样移来）。

use reqwest::Method;
use serde_json::{json, Value};

use crate::forge::api::{array, opt_str, str_field, u64_field, RepoUrls};
use crate::forge::ci::{gitlab_pipeline_state, summarize, CiRun};
use crate::forge::client::{ApiResponse, ForgeClient};
use crate::forge::constants as c;
use crate::forge::types::{
    ForgeCiStatus, ForgeMergeRequest, ForgeNamespace, ForgeNamespaceKind, ForgeResult,
    ForgeVisibility, MergeRequestDraft, RepoCreateSpec,
};

const GROUPS: &str = "/groups";
const NAMESPACE_T: &str = "/namespaces/{namespace}";
const PROJECTS: &str = "/projects";
const PROJECT_T: &str = "/projects/{project}";
const MRS_T: &str = "/projects/{project}/merge_requests";
const PIPELINES_T: &str = "/projects/{project}/pipelines";
/// Developer 及以上才能在群组里建项目（具体以群组设置为准，平台会最终裁决）。
const MIN_ACCESS_DEVELOPER: &str = "30";
const STATE_OPENED: &str = "opened";
/// GitLab 创建 MR 没有 draft 参数，草稿以标题前缀表示。
const DRAFT_TITLE_PREFIX: &str = "Draft: ";
const PIPELINE_NAME_PREFIX: &str = "pipeline #";
const LATEST_ONLY: &str = "1";

fn encode(path: &str) -> String {
    urlencoding::encode(path).into_owned()
}

pub async fn namespaces(client: &ForgeClient, login: &str) -> ForgeResult<Vec<ForgeNamespace>> {
    let mut out = vec![ForgeNamespace {
        kind: ForgeNamespaceKind::User,
        path: login.to_string(),
        display_name: login.to_string(),
    }];
    let query = [
        ("min_access_level", MIN_ACCESS_DEVELOPER),
        ("per_page", c::PAGE_SIZE),
    ];
    let response = client.get(GROUPS, GROUPS, &query).await?.ok()?;
    for group in array(&response.body) {
        if let Some(path) = opt_str(group, "full_path") {
            out.push(ForgeNamespace {
                kind: ForgeNamespaceKind::Group,
                display_name: opt_str(group, "full_name").unwrap_or_else(|| path.clone()),
                path,
            });
        }
    }
    Ok(out)
}

pub async fn create_repo(
    client: &ForgeClient,
    namespace: Option<&str>,
    spec: &RepoCreateSpec,
) -> ForgeResult<ApiResponse> {
    let visibility = match spec.visibility {
        ForgeVisibility::Private => "private",
        ForgeVisibility::Public => "public",
    };
    let mut body = json!({
        "name": spec.name,
        "path": spec.name,
        "visibility": visibility,
        "initialize_with_readme": false,
    });
    if let Some(ns) = namespace {
        let path = format!("/namespaces/{}", encode(ns));
        let resolved = client.get(NAMESPACE_T, &path, &[]).await?.ok()?;
        body["namespace_id"] = json!(u64_field(&resolved.body, "id")?);
    }
    client
        .send(Method::POST, PROJECTS, PROJECTS, &[], Some(&body))
        .await
}

pub async fn get_repo(client: &ForgeClient, repo: &str) -> ForgeResult<Value> {
    let path = format!("/projects/{}", encode(repo));
    Ok(client.get(PROJECT_T, &path, &[]).await?.ok()?.body)
}

pub fn parse_repo(body: &Value) -> ForgeResult<RepoUrls> {
    Ok(RepoUrls {
        full_path: str_field(body, "path_with_namespace")?,
        web_url: str_field(body, "web_url")?,
        https_url: str_field(body, "http_url_to_repo")?,
        ssh_url: str_field(body, "ssh_url_to_repo")?,
        default_branch: opt_str(body, "default_branch"),
    })
}

fn parse_merge_request(body: &Value) -> ForgeResult<ForgeMergeRequest> {
    let draft = ["draft", "work_in_progress"]
        .iter()
        .any(|key| body.get(*key).and_then(Value::as_bool).unwrap_or(false));
    Ok(ForgeMergeRequest {
        number: u64_field(body, "iid")?,
        url: str_field(body, "web_url")?,
        title: opt_str(body, "title").unwrap_or_default(),
        source_branch: opt_str(body, "source_branch").unwrap_or_default(),
        target_branch: opt_str(body, "target_branch").unwrap_or_default(),
        draft,
    })
}

pub async fn find_merge_request(
    client: &ForgeClient,
    repo: &str,
    source: &str,
) -> ForgeResult<Option<ForgeMergeRequest>> {
    let path = format!("/projects/{}/merge_requests", encode(repo));
    let query = [
        ("state", STATE_OPENED),
        ("source_branch", source),
        ("per_page", c::PAGE_SIZE),
    ];
    let response = client.get(MRS_T, &path, &query).await?.ok()?;
    array(&response.body)
        .first()
        .map(parse_merge_request)
        .transpose()
}

pub async fn create_merge_request(
    client: &ForgeClient,
    repo: &str,
    draft: &MergeRequestDraft,
) -> ForgeResult<ForgeMergeRequest> {
    let path = format!("/projects/{}/merge_requests", encode(repo));
    let title = if draft.draft && !draft.title.starts_with(DRAFT_TITLE_PREFIX) {
        format!("{DRAFT_TITLE_PREFIX}{}", draft.title)
    } else {
        draft.title.clone()
    };
    let body = json!({
        "source_branch": draft.source,
        "target_branch": draft.target,
        "title": title,
        "description": draft.body,
    });
    let response = client
        .send(Method::POST, MRS_T, &path, &[], Some(&body))
        .await?
        .ok()?;
    parse_merge_request(&response.body)
}

/// 取该提交最新的一条 pipeline。
pub async fn ci_status(client: &ForgeClient, repo: &str, sha: &str) -> ForgeResult<ForgeCiStatus> {
    let path = format!("/projects/{}/pipelines", encode(repo));
    let query = [
        ("sha", sha),
        ("order_by", "id"),
        ("sort", "desc"),
        ("per_page", LATEST_ONLY),
    ];
    let response = client.get(PIPELINES_T, &path, &query).await?.ok()?;
    let runs: Vec<CiRun> = array(&response.body)
        .first()
        .map(|pipeline| CiRun {
            name: pipeline_name(pipeline),
            state: gitlab_pipeline_state(&opt_str(pipeline, "status").unwrap_or_default()),
            web_url: opt_str(pipeline, "web_url"),
        })
        .into_iter()
        .collect();
    Ok(summarize(&runs))
}

fn pipeline_name(pipeline: &Value) -> String {
    opt_str(pipeline, "name").unwrap_or_else(|| {
        let id = pipeline
            .get("id")
            .and_then(Value::as_u64)
            .unwrap_or_default();
        format!("{PIPELINE_NAME_PREFIX}{id}")
    })
}
