//! GitHub 平台联动（命名空间、建仓、拉取请求、CI 状态）：图形版命令与终端桥共用，
//! 两种宿主都编（从 `forge::github` 原样移来）。

use reqwest::Method;
use serde_json::{json, Value};

use crate::forge::api::{array, opt_str, str_field, u64_field, RepoUrls};
use crate::forge::ci::{github_check_state, github_status_state, summarize, CiRun};
use crate::forge::client::{ApiResponse, ForgeClient};
use crate::forge::constants as c;
use crate::forge::types::{
    ForgeCiStatus, ForgeMergeRequest, ForgeNamespace, ForgeNamespaceKind, ForgeResult,
    ForgeVisibility, MergeRequestDraft, RepoCreateSpec,
};

const USER_ORGS: &str = "/user/orgs";
const USER_REPOS: &str = "/user/repos";
const ORG_REPOS_T: &str = "/orgs/{org}/repos";
const REPO_T: &str = "/repos/{repo}";
const PULLS_T: &str = "/repos/{repo}/pulls";
const CHECK_RUNS_T: &str = "/repos/{repo}/commits/{sha}/check-runs";
const STATUS_T: &str = "/repos/{repo}/commits/{sha}/status";
const STATE_OPEN: &str = "open";

pub async fn namespaces(client: &ForgeClient, login: &str) -> ForgeResult<Vec<ForgeNamespace>> {
    let mut out = vec![ForgeNamespace {
        kind: ForgeNamespaceKind::User,
        path: login.to_string(),
        display_name: login.to_string(),
    }];
    let query = [("per_page", c::PAGE_SIZE)];
    let response = client.get(USER_ORGS, USER_ORGS, &query).await?.ok()?;
    for org in array(&response.body) {
        if let Some(name) = opt_str(org, "login") {
            out.push(ForgeNamespace {
                kind: ForgeNamespaceKind::Organization,
                display_name: name.clone(),
                path: name,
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
    let body = json!({
        "name": spec.name,
        "private": spec.visibility == ForgeVisibility::Private,
        "auto_init": false,
    });
    match namespace {
        None => {
            client
                .send(Method::POST, USER_REPOS, USER_REPOS, &[], Some(&body))
                .await
        }
        Some(org) => {
            let path = format!("/orgs/{org}/repos");
            client
                .send(Method::POST, ORG_REPOS_T, &path, &[], Some(&body))
                .await
        }
    }
}

pub async fn get_repo(client: &ForgeClient, repo: &str) -> ForgeResult<Value> {
    let path = format!("/repos/{repo}");
    Ok(client.get(REPO_T, &path, &[]).await?.ok()?.body)
}

pub fn parse_repo(body: &Value) -> ForgeResult<RepoUrls> {
    Ok(RepoUrls {
        full_path: str_field(body, "full_name")?,
        web_url: str_field(body, "html_url")?,
        https_url: str_field(body, "clone_url")?,
        ssh_url: str_field(body, "ssh_url")?,
        default_branch: opt_str(body, "default_branch"),
    })
}

fn parse_pull(body: &Value) -> ForgeResult<ForgeMergeRequest> {
    let branch = |side: &str| {
        body.get(side)
            .and_then(|v| opt_str(v, "ref"))
            .unwrap_or_default()
    };
    Ok(ForgeMergeRequest {
        number: u64_field(body, "number")?,
        url: str_field(body, "html_url")?,
        title: opt_str(body, "title").unwrap_or_default(),
        source_branch: branch("head"),
        target_branch: branch("base"),
        draft: body.get("draft").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn owner_of(repo: &str) -> &str {
    repo.split(c::PATH_SEPARATOR).next().unwrap_or(repo)
}

pub async fn find_pull(
    client: &ForgeClient,
    repo: &str,
    source: &str,
) -> ForgeResult<Option<ForgeMergeRequest>> {
    let path = format!("/repos/{repo}/pulls");
    let head = format!("{}:{source}", owner_of(repo));
    let query = [
        ("state", STATE_OPEN),
        ("head", head.as_str()),
        ("per_page", c::PAGE_SIZE),
    ];
    let response = client.get(PULLS_T, &path, &query).await?.ok()?;
    array(&response.body).first().map(parse_pull).transpose()
}

pub async fn create_pull(
    client: &ForgeClient,
    repo: &str,
    draft: &MergeRequestDraft,
) -> ForgeResult<ForgeMergeRequest> {
    let path = format!("/repos/{repo}/pulls");
    let body = json!({
        "title": draft.title,
        "body": draft.body,
        "head": draft.source,
        "base": draft.target,
        "draft": draft.draft,
    });
    let response = client
        .send(Method::POST, PULLS_T, &path, &[], Some(&body))
        .await?
        .ok()?;
    parse_pull(&response.body)
}

pub async fn ci_status(client: &ForgeClient, repo: &str, sha: &str) -> ForgeResult<ForgeCiStatus> {
    let query = [("per_page", c::PAGE_SIZE)];
    let checks_path = format!("/repos/{repo}/commits/{sha}/check-runs");
    let checks = client.get(CHECK_RUNS_T, &checks_path, &query).await?.ok()?;
    let status_path = format!("/repos/{repo}/commits/{sha}/status");
    let statuses = client.get(STATUS_T, &status_path, &query).await?.ok()?;
    Ok(summarize(&merge_runs(&checks.body, &statuses.body)))
}

/// 合并 check runs 与 commit statuses 为统一运行列表。
pub fn merge_runs(checks: &Value, statuses: &Value) -> Vec<CiRun> {
    let empty = Value::Null;
    let check_runs = checks.get("check_runs").unwrap_or(&empty);
    let mut runs: Vec<CiRun> = array(check_runs)
        .iter()
        .map(|run| CiRun {
            name: opt_str(run, "name").unwrap_or_default(),
            state: github_check_state(
                &opt_str(run, "status").unwrap_or_default(),
                run.get("conclusion").and_then(Value::as_str),
            ),
            web_url: opt_str(run, "html_url").or_else(|| opt_str(run, "details_url")),
        })
        .collect();
    let status_list = statuses.get("statuses").unwrap_or(&empty);
    runs.extend(array(status_list).iter().map(|status| CiRun {
        name: opt_str(status, "context").unwrap_or_default(),
        state: github_status_state(&opt_str(status, "state").unwrap_or_default()),
        web_url: opt_str(status, "target_url"),
    }));
    runs
}
