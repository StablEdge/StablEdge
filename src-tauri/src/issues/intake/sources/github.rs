//! GitHub 来源：拉 issue / PR 与评论（`since` 增量 + 翻页），发评论，校验令牌。
//! HTTP 复用 forge 的客户端（只允许 https、限流重试、响应里的令牌打码、日志只记路径模板）。

use super::constants::{
    GH_DIRECTION_ASC, GH_HEADER_SCOPES, GH_PATH_USER, GH_PERMISSION_ISSUES_ENABLED,
    GH_PERMISSION_ISSUES_READ, GH_PER_PAGE, GH_SCOPE_PUBLIC_REPO, GH_SCOPE_REPO, GH_SORT_UPDATED,
    GH_STATE_OPEN, GH_TEMPLATE_COMMENT, GH_TEMPLATE_COMMENTS, GH_TEMPLATE_ISSUES,
    GH_TEMPLATE_ISSUE_COMMENTS, GH_TEMPLATE_REPO,
};
use super::github_parse::{self, comment_trigger_with, issue_trigger_with, parse_reply_target};
use super::{format_time_ms, Pulled};
use crate::forge::client::ForgeClient;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_SOURCE_FAILED};
use crate::issues::intake::constants::POLL_MAX_PAGES;
use crate::issues::intake::credentials::IntakeConnectionCheck;
use crate::issues::intake::public_types::RepoVisibility;
use reqwest::Method;
use serde_json::{json, Value};

const PAGE_PARAM: &str = "page";
const HTTP_NOT_FOUND: u16 = 404;
const HTTP_GONE: u16 = 410;
const HTTP_UNAUTHORIZED: u16 = 401;
const TOKEN_REJECTED: &str = "令牌无效或已过期";

fn failed(message: impl Into<String>) -> IssueError {
    IssueError::new(ISSUE_INTAKE_SOURCE_FAILED, message)
}

pub struct GithubSource {
    client: ForgeClient,
}

impl GithubSource {
    /// 用已建好的客户端（共用取凭据 `forge_credential` 选出的那份令牌与出口）。
    pub fn from_client(client: ForgeClient) -> Self {
        Self { client }
    }

    async fn get_page(
        &self,
        template: &str,
        path: &str,
        query: &[(&str, &str)],
    ) -> IssueResult<Vec<Value>> {
        let response = self
            .client
            .get(template, path, query)
            .await
            .map_err(|e| failed(e.message))?
            .ok()
            .map_err(|e| failed(e.message))?;
        Ok(response.body.as_array().cloned().unwrap_or_default())
    }

    /// 翻页拉一个列表接口，直到不满一页或到页数上限。
    async fn get_all(
        &self,
        template: &str,
        path: &str,
        since: &str,
        extra: &[(&str, &str)],
    ) -> IssueResult<Vec<Value>> {
        let mut out = Vec::new();
        for page in 1..=POLL_MAX_PAGES {
            let page_text = page.to_string();
            let mut query: Vec<(&str, &str)> = vec![
                ("since", since),
                ("sort", GH_SORT_UPDATED),
                ("direction", GH_DIRECTION_ASC),
                ("per_page", GH_PER_PAGE),
                (PAGE_PARAM, &page_text),
            ];
            query.extend_from_slice(extra);
            let items = self.get_page(template, path, &query).await?;
            let full = items.len().to_string() == GH_PER_PAGE;
            out.extend(items);
            if !full {
                break;
            }
        }
        Ok(out)
    }

    /// 拉一个仓库自 `since_ms` 以来的 issue / PR 与评论，只留指派给我或 @ 我的；`open_to_all`
    /// （设成公开的仓库，Q308）时全部交给准入，由 `public_gate` 决定收不收。
    pub async fn pull(
        &self,
        repo: &str,
        login: &str,
        since_ms: i64,
        open_to_all: bool,
    ) -> IssueResult<Pulled> {
        let since = format_time_ms(since_ms);
        let mut pulled = Pulled::default();
        let issues_path = format!("/repos/{repo}/issues");
        let issues = self
            .get_all(
                GH_TEMPLATE_ISSUES,
                &issues_path,
                &since,
                &[("state", GH_STATE_OPEN)],
            )
            .await?;
        for item in &issues {
            if let Some(at) = github_parse::updated_ms(item) {
                pulled.see(at);
            }
            pulled
                .triggers
                .extend(issue_trigger_with(repo, item, login, open_to_all));
        }
        let comments_path = format!("/repos/{repo}/issues/comments");
        let comments = self
            .get_all(GH_TEMPLATE_COMMENTS, &comments_path, &since, &[])
            .await?;
        for item in &comments {
            if let Some(at) = github_parse::updated_ms(item) {
                pulled.see(at);
            }
            pulled
                .triggers
                .extend(comment_trigger_with(repo, item, login, open_to_all));
        }
        Ok(pulled)
    }

    /// 在 issue / PR 下发一条评论（回复来源）。
    pub async fn comment(&self, target: &str, body: &str) -> Result<(), String> {
        let (repo, number) =
            parse_reply_target(target).ok_or_else(|| format!("回复目标格式不对：{target}"))?;
        let path = format!("/repos/{repo}/issues/{number}/comments");
        self.client
            .send(
                Method::POST,
                GH_TEMPLATE_ISSUE_COMMENTS,
                &path,
                &[],
                Some(&json!({ "body": body })),
            )
            .await
            .map_err(|e| e.message)?
            .ok()
            .map(|_| ())
            .map_err(|e| e.message)
    }

    /// 按 id 取一条 issue / PR 评论的正文（`GET /repos/{repo}/issues/comments/{id}`）。
    /// 返回作者 login、正文和所属 issue 的 `issue_url`（归属由调用方用
    /// [`github_parse::comment_in_issue`] 核对）；id 不是纯数字时不发请求直接报错。
    pub async fn comment_body(
        &self,
        repo: &str,
        comment_id: &str,
    ) -> IssueResult<github_parse::CommentDetail> {
        let id = comment_id.trim();
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
            return Err(failed("评论 id 格式不对"));
        }
        let path = format!("/repos/{repo}/issues/comments/{id}");
        let response = self
            .client
            .get(GH_TEMPLATE_COMMENT, &path, &[])
            .await
            .map_err(|e| failed(e.message))?
            .ok()
            .map_err(|e| failed(e.message))?;
        Ok(github_parse::comment_detail(&response.body))
    }

    /// 校验令牌：能读出账号；classic token 看作用域头，fine-grained 逐仓库探测能否读 issue。
    /// 结果只含成功与否、缺的权限与 login。
    pub async fn check(&self, repos: &[String]) -> IntakeConnectionCheck {
        let response = match self.client.get(GH_PATH_USER, GH_PATH_USER, &[]).await {
            Ok(response) => response,
            Err(error) => return fail_check(error.message),
        };
        if response.status == HTTP_UNAUTHORIZED || !response.is_success() {
            return fail_check(TOKEN_REJECTED.to_owned());
        }
        let login = response
            .body
            .get("login")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let mut missing = Vec::new();
        let mut visibility = Vec::new();
        if let Some(scopes) = response.header(GH_HEADER_SCOPES) {
            let has = |name: &str| scopes.split(',').any(|s| s.trim() == name);
            if !has(GH_SCOPE_REPO) && !has(GH_SCOPE_PUBLIC_REPO) {
                missing.push(GH_SCOPE_REPO.to_owned());
            }
        }
        for repo in repos {
            let path = format!("/repos/{repo}");
            match self.client.get(GH_TEMPLATE_REPO, &path, &[]).await {
                Ok(r) if r.is_success() => {
                    if let Some(private) = r.body.get("private").and_then(Value::as_bool) {
                        visibility.push(RepoVisibility {
                            repo: repo.clone(),
                            private,
                        });
                    }
                    if r.body.get("has_issues").and_then(Value::as_bool) == Some(false) {
                        missing.push(format!("{repo}: {GH_PERMISSION_ISSUES_ENABLED}"));
                    }
                }
                Ok(r) if r.status == HTTP_NOT_FOUND || r.status == HTTP_GONE => {
                    missing.push(format!("{repo}: {GH_PERMISSION_ISSUES_READ}"));
                }
                Ok(r) => missing.push(format!("{repo}: HTTP {}", r.status)),
                Err(error) => return fail_check(error.message),
            }
        }
        missing.sort();
        missing.dedup();
        IntakeConnectionCheck {
            ok: missing.is_empty(),
            missing_scopes: missing,
            message: None,
            identity: Some(login).filter(|l| !l.is_empty()),
            problems: Vec::new(),
            repo_visibility: visibility,
            github_credential: None,
        }
    }
}

fn fail_check(message: String) -> IntakeConnectionCheck {
    IntakeConnectionCheck {
        ok: false,
        missing_scopes: Vec::new(),
        message: Some(message),
        identity: None,
        ..Default::default()
    }
}
