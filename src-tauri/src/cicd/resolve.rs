//! 本地项目 → 平台仓库 + 账号（§4.0 对齐）。远端默认 origin，账号同主机自动选，
//! 只有多个候选时才需要用户选择，选择结果按仓库根目录记在 `cicd` 存储域。

use std::path::Path;

use super::codes;
use super::localgit;
use super::platform::CicdApi;
use super::store::CicdStore;
use super::types::{CicdBinding, CicdProject, CicdProjectStatus};
use super::workflows;
use crate::forge::accounts::{candidates, platform_of};
use crate::forge::oauth::refresh::api_fresh;
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgePlatform, ForgeResult};
use crate::git_status::forge::GitProvider;
use crate::git_status::remotes::{load_remotes, GitRemoteInfo};

/// 已知权限范围时，能写（运行 / 取消 / 重跑）需要的权限。
const GITHUB_WRITE_SCOPES: &[&str] = &["repo", "workflow"];
const GITLAB_WRITE_SCOPES: &[&str] = &["api"];

/// 解析结果（含可直接调用的账号）。
pub struct Resolved {
    pub project: CicdProject,
    pub account: Option<ForgeAccountInfo>,
}

/// 绑定里指定的远端优先，否则 `origin`，再否则第一个可识别的远端。
pub fn choose_remote<'a>(
    remotes: &'a [GitRemoteInfo],
    binding: &CicdBinding,
) -> Option<&'a GitRemoteInfo> {
    let usable = |r: &&GitRemoteInfo| r.host.is_some() && r.repo_path.is_some();
    binding
        .remote
        .as_deref()
        .and_then(|name| remotes.iter().filter(usable).find(|r| r.name == name))
        .or_else(|| crate::forge::workflow::pick_remote(remotes))
}

pub fn can_write(account: &ForgeAccountInfo) -> bool {
    let Some(scopes) = &account.scopes else {
        return true;
    };
    let needed = match account.platform {
        ForgePlatform::Github => GITHUB_WRITE_SCOPES,
        ForgePlatform::Gitlab => GITLAB_WRITE_SCOPES,
        ForgePlatform::Gitee => return false,
    };
    scopes.iter().any(|s| needed.contains(&s.as_str()))
}

/// 纯逻辑部分：给定远端、账号、绑定，算出接入状态。
pub fn resolve_with(
    repo_root: &str,
    remotes: &[GitRemoteInfo],
    accounts: &[ForgeAccountInfo],
    binding: &CicdBinding,
) -> Resolved {
    let mut project = CicdProject {
        status: CicdProjectStatus::NoRemote,
        repo_root: repo_root.to_string(),
        remote: None,
        remotes: remotes.iter().map(|r| r.name.clone()).collect(),
        platform: None,
        host: None,
        repo_path: None,
        account_key: None,
        candidates: Vec::new(),
        can_write: false,
        has_config: false,
    };
    let Some(remote) = choose_remote(remotes, binding) else {
        return Resolved {
            project,
            account: None,
        };
    };
    project.remote = Some(remote.name.clone());
    project.host = remote.host.clone();
    project.repo_path = remote.repo_path.clone();
    let platform = match remote.provider {
        GitProvider::Other => None,
        GitProvider::Github => Some(ForgePlatform::Github),
        GitProvider::Gitlab => Some(ForgePlatform::Gitlab),
        provider => {
            project.platform = platform_of(provider);
            project.status = CicdProjectStatus::Unsupported;
            return Resolved {
                project,
                account: None,
            };
        }
    };
    project.platform = platform;
    let host = remote.host.as_deref().unwrap_or_default();
    let found: Vec<&ForgeAccountInfo> = candidates(accounts, platform, host)
        .into_iter()
        .filter(|a| a.platform != ForgePlatform::Gitee)
        .collect();
    project.candidates = found.iter().map(|a| a.key.clone()).collect();
    let chosen = binding
        .account_key
        .as_deref()
        .and_then(|key| found.iter().find(|a| a.key == key))
        .or_else(|| (found.len() == 1).then(|| &found[0]))
        .map(|a| (*a).clone());
    project.status = match (&chosen, found.len()) {
        (Some(_), _) => CicdProjectStatus::Ready,
        (None, 0) => CicdProjectStatus::AccountRequired,
        (None, _) => CicdProjectStatus::AccountChoice,
    };
    if let Some(account) = &chosen {
        project.platform = Some(account.platform);
        project.account_key = Some(account.key.clone());
        project.can_write = can_write(account);
    }
    Resolved {
        project,
        account: chosen,
    }
}

/// 读远端 + 账号 + 绑定，解析当前项目。
pub async fn resolve(
    accounts: &AccountStore,
    store: &CicdStore,
    repo_root: &Path,
) -> ForgeResult<Resolved> {
    let owned = localgit::envs(repo_root).await?;
    let envs: Vec<(&str, &str)> = owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let remotes = load_remotes(repo_root, &envs).await;
    let key = repo_root.to_string_lossy().to_string();
    let binding = store.binding(&key)?;
    let mut resolved = resolve_with(&key, &remotes, &accounts.list()?, &binding);
    if let Some(platform) = resolved.project.platform {
        resolved.project.has_config = !workflows::discover(repo_root, platform).is_empty();
    }
    Ok(resolved)
}

/// 要求项目已就绪，返回平台 API（设备码令牌快过期时先刷新）。
pub async fn api(accounts: &AccountStore, resolved: &Resolved) -> ForgeResult<CicdApi> {
    let project = &resolved.project;
    match (project.status, &resolved.account, &project.repo_path) {
        (CicdProjectStatus::Ready, Some(account), Some(repo)) => {
            CicdApi::new(api_fresh(accounts, account).await?, repo.clone())
        }
        (CicdProjectStatus::AccountChoice, _, _) => Err(ForgeError::new(
            codes::ACCOUNT_CHOICE_REQUIRED,
            "该主机有多个账号，请先在项目里选择一个".into(),
        )),
        (CicdProjectStatus::AccountRequired, _, _) => Err(ForgeError::new(
            crate::forge::codes::ACCOUNT_REQUIRED,
            format!(
                "还没有连接 {} 的账号",
                project.host.as_deref().unwrap_or_default()
            ),
        )),
        _ => Err(ForgeError::new(
            codes::NOT_AVAILABLE,
            "当前项目没有可用的 CI/CD 平台".into(),
        )),
    }
}

#[cfg(test)]
#[path = "resolve_tests.rs"]
mod tests;
