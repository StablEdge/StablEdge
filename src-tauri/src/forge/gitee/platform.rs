//! Gitee 平台联动（命名空间、建仓、拉取请求）：图形版命令与终端桥共用，
//! 两种宿主都编（从 `forge::gitee` 原样移来）。

use reqwest::Method;
use serde_json::{json, Value};

use crate::forge::api::{array, opt_str, str_field, u64_field, RepoUrls};
use crate::forge::client::{ApiResponse, ForgeClient};
use crate::forge::constants as c;
use crate::forge::types::{
    ForgeMergeRequest, ForgeNamespace, ForgeNamespaceKind, ForgeResult, ForgeVisibility,
    MergeRequestDraft, RepoCreateSpec,
};

const USER_ORGS: &str = "/user/orgs";
const USER_REPOS: &str = "/user/repos";
const ORG_REPOS_T: &str = "/orgs/{org}/repos";
const REPO_T: &str = "/repos/{repo}";
const PULLS_T: &str = "/repos/{repo}/pulls";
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
        if let Some(path) = opt_str(org, "login").or_else(|| opt_str(org, "path")) {
            out.push(ForgeNamespace {
                kind: ForgeNamespaceKind::Organization,
                display_name: opt_str(org, "name").unwrap_or_else(|| path.clone()),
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
    let body = json!({
        "name": spec.name,
        "path": spec.name,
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

/// Gitee 的 `html_url` 带 `.git` 后缀：网页地址去掉，HTTPS 克隆地址保证带上。
pub fn parse_repo(body: &Value) -> ForgeResult<RepoUrls> {
    let html = str_field(body, "html_url")?;
    let web_url = html
        .strip_suffix(c::GIT_SUFFIX)
        .unwrap_or(&html)
        .to_string();
    Ok(RepoUrls {
        full_path: str_field(body, "full_name")?,
        https_url: format!("{web_url}{}", c::GIT_SUFFIX),
        web_url,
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

pub async fn find_pull(
    client: &ForgeClient,
    repo: &str,
    source: &str,
) -> ForgeResult<Option<ForgeMergeRequest>> {
    let path = format!("/repos/{repo}/pulls");
    let query = [("state", STATE_OPEN), ("per_page", c::PAGE_SIZE)];
    let response = client.get(PULLS_T, &path, &query).await?.ok()?;
    // Gitee 的 head 过滤对同仓库分支不稳定：取回后在本地按源分支筛选。
    array(&response.body)
        .iter()
        .find(|pull| {
            pull.get("head")
                .and_then(|h| h.get("ref"))
                .and_then(Value::as_str)
                == Some(source)
        })
        .map(parse_pull)
        .transpose()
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
