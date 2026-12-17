//! 平台联动（命名空间、建仓、合并请求、CI 状态）：图形版命令与终端桥（`forge.platform.*`）
//! 都经 `commands::forge_platform_core` 调这里（从 `forge::workflow` 原样移来）。

use std::path::{Path, PathBuf};

use super::{pick_remote, resolve_root};
use crate::forge::accounts::{platform_of, select_account};
use crate::forge::codes;
use crate::forge::oauth::refresh::call_with_refresh;
use crate::forge::store::AccountStore;
use crate::forge::types::{
    ForgeAccountInfo, ForgeCiStatus, ForgeError, ForgeMergeRequest, ForgeNamespace, ForgeRepoInfo,
    ForgeResult, MergeRequestDraft, RepoCreateSpec,
};
use crate::git_status::forge::GitProvider;
use crate::git_status::member_scope::member_git_env;
use crate::git_status::remotes::{load_remotes, GitRemoteInfo};

/// 仓库远端定位到的平台仓库与账号。
pub struct RepoTarget {
    pub account: ForgeAccountInfo,
    pub repo_path: String,
}

async fn read_remotes(repo_root: &Path) -> ForgeResult<Vec<GitRemoteInfo>> {
    let env = member_git_env(repo_root)?.ok_or_else(|| {
        ForgeError::new(
            crate::git_ops::codes::NOT_A_REPO,
            "目标目录不是 git 仓库".into(),
        )
    })?;
    Ok(load_remotes(repo_root, &env.pairs()).await)
}

/// 由远端选账号；远端平台不在首批范围时返回 `FORGE_NOT_SUPPORTED`。
pub fn target_from_remotes(
    remotes: &[GitRemoteInfo],
    accounts: &[ForgeAccountInfo],
) -> ForgeResult<RepoTarget> {
    let remote = pick_remote(remotes)
        .ok_or_else(|| ForgeError::new(codes::ACCOUNT_REQUIRED, "仓库还没有可识别的远端".into()))?;
    let platform = match remote.provider {
        GitProvider::Other => None,
        provider => Some(platform_of(provider).ok_or_else(|| {
            ForgeError::new(codes::NOT_SUPPORTED, "该托管平台暂不支持平台联动".into())
        })?),
    };
    let host = remote.host.as_deref().unwrap_or_default();
    let account = select_account(accounts, platform, host, None)?;
    Ok(RepoTarget {
        account,
        repo_path: remote.repo_path.clone().unwrap_or_default(),
    })
}

async fn repo_target(
    store: &AccountStore,
    root: &Path,
    allowed_roots: &[PathBuf],
) -> ForgeResult<RepoTarget> {
    let repo_root = resolve_root(root, allowed_roots)?;
    let remotes = read_remotes(&repo_root).await?;
    target_from_remotes(&remotes, &store.list()?)
}

/// 命名空间：指定账号时用该账号；否则按仓库远端选账号。
pub async fn namespaces(
    store: &AccountStore,
    root: Option<&Path>,
    account: Option<&str>,
    allowed_roots: &[PathBuf],
) -> ForgeResult<Vec<ForgeNamespace>> {
    let account = match (account, root) {
        (Some(key), _) => store.find(key)?,
        (None, Some(root)) => {
            let repo_root = resolve_root(root, allowed_roots)?;
            let remotes = read_remotes(&repo_root).await?;
            target_from_remotes(&remotes, &store.list()?)?.account
        }
        (None, None) => {
            return Err(ForgeError::new(
                codes::ACCOUNT_REQUIRED,
                "请选择要使用的账号".into(),
            ))
        }
    };
    let login = account.login.as_str();
    call_with_refresh(
        store,
        &account,
        |api| async move { api.namespaces(login).await },
    )
    .await
}

/// 创建空仓库，或（`use_existing`）查询已有仓库的地址。不执行任何 git 操作。
pub async fn repo_create(
    store: &AccountStore,
    root: &Path,
    account_key: &str,
    spec: &RepoCreateSpec,
    use_existing: bool,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeRepoInfo> {
    resolve_root(root, allowed_roots)?;
    let account = store.find(account_key)?;
    let login = account.login.as_str();
    call_with_refresh(store, &account, |api| async move {
        if use_existing {
            return api
                .existing_repo(login, spec.namespace.as_deref(), &spec.name, spec.protocol)
                .await;
        }
        api.create_repo(login, spec).await
    })
    .await
}

pub async fn merge_request_find(
    store: &AccountStore,
    root: &Path,
    source: &str,
    allowed_roots: &[PathBuf],
) -> ForgeResult<Option<ForgeMergeRequest>> {
    let target = repo_target(store, root, allowed_roots).await?;
    let repo_path = target.repo_path.as_str();
    call_with_refresh(store, &target.account, |api| async move {
        api.find_merge_request(repo_path, source).await
    })
    .await
}

/// 合并请求表单（target 为空时取平台默认分支）。
pub struct MergeRequestInput<'a> {
    pub source: &'a str,
    pub target: Option<&'a str>,
    pub title: &'a str,
    pub body: &'a str,
    pub draft: bool,
}

pub async fn merge_request_create(
    store: &AccountStore,
    root: &Path,
    input: MergeRequestInput<'_>,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeMergeRequest> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err(ForgeError::new(codes::INVALID_INPUT, "标题不能为空".into()));
    }
    let repo = repo_target(store, root, allowed_roots).await?;
    let repo_path = repo.repo_path.as_str();
    let explicit = input.target.map(str::trim).filter(|t| !t.is_empty());
    let input = &input;
    call_with_refresh(store, &repo.account, |api| async move {
        let target = match explicit {
            Some(target) => target.to_string(),
            None => api
                .repo_urls(repo_path)
                .await?
                .default_branch
                .ok_or_else(|| {
                    ForgeError::new(codes::API_FAILED, "无法读取仓库的默认分支".into())
                })?,
        };
        let draft = MergeRequestDraft {
            source: input.source.to_string(),
            target,
            title: title.to_string(),
            body: input.body.to_string(),
            draft: input.draft,
        };
        api.create_merge_request(repo_path, &draft).await
    })
    .await
}

pub async fn ci_status(
    store: &AccountStore,
    root: &Path,
    commit: &str,
    allowed_roots: &[PathBuf],
) -> ForgeResult<ForgeCiStatus> {
    let target = repo_target(store, root, allowed_roots).await?;
    let repo_path = target.repo_path.as_str();
    call_with_refresh(store, &target.account, |api| async move {
        api.ci_status(repo_path, commit).await
    })
    .await
}
