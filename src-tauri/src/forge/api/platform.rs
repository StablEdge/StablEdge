//! 平台联动入口（命名空间、建仓、合并请求、CI 状态）与对应的入参校验：图形版命令与终端桥
//! 共用，两种宿主都编（从 `forge::api` 原样移来）。

use serde_json::Value;

use super::{invalid, is_name_char, validate_branch, validate_commit, validate_path_like};
use super::{validate_repo_path, ForgeApi};
use crate::forge::client::status_error;
use crate::forge::codes;
use crate::forge::constants as c;
use crate::forge::types::{
    ForgeCiStatus, ForgeCloneProtocol, ForgeError, ForgeMergeRequest, ForgeNamespace,
    ForgePlatform, ForgeRepoInfo, ForgeResult, MergeRequestDraft, RepoCreateSpec,
};
use crate::forge::{gitee, github, gitlab};

/// 创建仓库时可能代表「同名已存在」的状态码（各平台不一：409 / 422 / 400）。
const CREATE_CONFLICT_STATUSES: &[u16] = &[
    c::STATUS_BAD_REQUEST,
    c::STATUS_CONFLICT,
    c::STATUS_UNPROCESSABLE,
];

/// 平台返回的仓库地址集合。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoUrls {
    pub full_path: String,
    pub web_url: String,
    pub https_url: String,
    pub ssh_url: String,
    pub default_branch: Option<String>,
}

impl RepoUrls {
    fn into_info(self, protocol: ForgeCloneProtocol, created: bool) -> ForgeRepoInfo {
        let remote_url = match protocol {
            ForgeCloneProtocol::Https => self.https_url.clone(),
            ForgeCloneProtocol::Ssh => self.ssh_url.clone(),
        };
        ForgeRepoInfo {
            full_path: self.full_path,
            web_url: self.web_url,
            https_url: self.https_url,
            ssh_url: self.ssh_url,
            protocol,
            remote_url,
            default_branch: self.default_branch,
            created,
        }
    }
}

impl ForgeApi {
    pub async fn namespaces(&self, login: &str) -> ForgeResult<Vec<ForgeNamespace>> {
        match self.platform {
            ForgePlatform::Github => github::namespaces(&self.client, login).await,
            ForgePlatform::Gitlab => gitlab::namespaces(&self.client, login).await,
            ForgePlatform::Gitee => gitee::namespaces(&self.client, login).await,
        }
    }

    /// 创建空仓库（不初始化 README / license / .gitignore）。同名已存在 → `FORGE_REPO_EXISTS`。
    pub async fn create_repo(
        &self,
        login: &str,
        spec: &RepoCreateSpec,
    ) -> ForgeResult<ForgeRepoInfo> {
        validate_repo_name(&spec.name)?;
        let namespace = personal_or_namespace(login, spec.namespace.as_deref())?;
        let response = match self.platform {
            ForgePlatform::Github => github::create_repo(&self.client, namespace, spec).await?,
            ForgePlatform::Gitlab => gitlab::create_repo(&self.client, namespace, spec).await?,
            ForgePlatform::Gitee => gitee::create_repo(&self.client, namespace, spec).await?,
        };
        if response.is_success() {
            return Ok(self
                .parse_repo(&response.body)?
                .into_info(spec.protocol, true));
        }
        if CREATE_CONFLICT_STATUSES.contains(&response.status) {
            let full_path = format!("{}/{}", namespace.unwrap_or(login), spec.name);
            if self.repo_urls(&full_path).await.is_ok() {
                return Err(ForgeError::new(
                    codes::REPO_EXISTS,
                    format!("仓库 {full_path} 已存在"),
                ));
            }
        }
        Err(status_error(response.status, &response.body))
    }

    /// 查询已有仓库（「使用这个已有的仓库」）。
    pub async fn existing_repo(
        &self,
        login: &str,
        namespace: Option<&str>,
        name: &str,
        protocol: ForgeCloneProtocol,
    ) -> ForgeResult<ForgeRepoInfo> {
        validate_repo_name(name)?;
        let owner = personal_or_namespace(login, namespace)?.unwrap_or(login);
        let urls = self.repo_urls(&format!("{owner}/{name}")).await?;
        Ok(urls.into_info(protocol, false))
    }

    pub async fn repo_urls(&self, repo_path: &str) -> ForgeResult<RepoUrls> {
        validate_repo_path(repo_path)?;
        let body = match self.platform {
            ForgePlatform::Github => github::get_repo(&self.client, repo_path).await?,
            ForgePlatform::Gitlab => gitlab::get_repo(&self.client, repo_path).await?,
            ForgePlatform::Gitee => gitee::get_repo(&self.client, repo_path).await?,
        };
        self.parse_repo(&body)
    }

    fn parse_repo(&self, body: &Value) -> ForgeResult<RepoUrls> {
        match self.platform {
            ForgePlatform::Github => github::parse_repo(body),
            ForgePlatform::Gitlab => gitlab::parse_repo(body),
            ForgePlatform::Gitee => gitee::parse_repo(body),
        }
    }

    pub async fn find_merge_request(
        &self,
        repo_path: &str,
        source: &str,
    ) -> ForgeResult<Option<ForgeMergeRequest>> {
        validate_repo_path(repo_path)?;
        validate_branch(source)?;
        match self.platform {
            ForgePlatform::Github => github::find_pull(&self.client, repo_path, source).await,
            ForgePlatform::Gitlab => {
                gitlab::find_merge_request(&self.client, repo_path, source).await
            }
            ForgePlatform::Gitee => gitee::find_pull(&self.client, repo_path, source).await,
        }
    }

    pub async fn create_merge_request(
        &self,
        repo_path: &str,
        draft: &MergeRequestDraft,
    ) -> ForgeResult<ForgeMergeRequest> {
        validate_repo_path(repo_path)?;
        validate_branch(&draft.source)?;
        validate_branch(&draft.target)?;
        match self.platform {
            ForgePlatform::Github => github::create_pull(&self.client, repo_path, draft).await,
            ForgePlatform::Gitlab => {
                gitlab::create_merge_request(&self.client, repo_path, draft).await
            }
            ForgePlatform::Gitee => gitee::create_pull(&self.client, repo_path, draft).await,
        }
    }

    pub async fn ci_status(&self, repo_path: &str, commit: &str) -> ForgeResult<ForgeCiStatus> {
        validate_repo_path(repo_path)?;
        validate_commit(commit)?;
        match self.platform {
            ForgePlatform::Github => github::ci_status(&self.client, repo_path, commit).await,
            ForgePlatform::Gitlab => gitlab::ci_status(&self.client, repo_path, commit).await,
            ForgePlatform::Gitee => Ok(ForgeCiStatus::unsupported()),
        }
    }
}

/// 命名空间等于自己的账号名时按个人命名空间处理。
fn personal_or_namespace<'a>(
    login: &str,
    namespace: Option<&'a str>,
) -> ForgeResult<Option<&'a str>> {
    match namespace.map(str::trim).filter(|ns| !ns.is_empty()) {
        None => Ok(None),
        Some(ns) if ns.eq_ignore_ascii_case(login) => Ok(None),
        Some(ns) => {
            validate_namespace(ns)?;
            Ok(Some(ns))
        }
    }
}

pub fn validate_repo_name(name: &str) -> ForgeResult<()> {
    let ok = !name.is_empty()
        && name.len() <= c::REPO_NAME_MAX_LEN
        && !name.starts_with(c::OPTION_PREFIX)
        && !name.starts_with(c::CURRENT_SEGMENT)
        && !name.ends_with(c::GIT_SUFFIX)
        && name
            .chars()
            .all(|ch| is_name_char(ch, c::REPO_NAME_EXTRA_CHARS));
    ok.then_some(())
        .ok_or_else(|| invalid("仓库名只能包含字母、数字、. _ -"))
}

pub fn validate_namespace(namespace: &str) -> ForgeResult<()> {
    validate_path_like(namespace).map_err(|_| invalid("命名空间不合法"))
}
