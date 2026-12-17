//! `git_ensure_repo` 编排：用户点「启用版本管理」时，非仓库则 `git init` + 首次提交
//! 建立 HEAD；已是仓库则幂等返回。打开项目不会自动调用它。
//!
//! 身份不写占位值：用用户已有的全局身份，没有时返回 `GIT_OPS_IDENTITY_MISSING`，
//! 由前端走 §4.6 的身份引导，用户填写后带 `identity` 重发。
//!
//! 只认 `root/.git` 为已有仓库；但祖先目录有 `.git` 时也不 init——在别人仓库的
//! 子目录里再建 `.git`，外层仓库就看不到里面的新文件了。目录下已有子仓库时同样
//! 不 init：外层仓库会把子仓库当成嵌入仓库收进首提。
//! 首次提交前把常见依赖与构建产物写进 `.git/info/exclude`。
//!
//! 域入口 [`ensure_repo`]、它的请求 / 响应类型，以及写链共用的根解析 [`resolve_git_root`] 也在这里
//! （只有图形版编译），由 `git_ops` 在 `gui` 下转出，对外路径仍是 `git_ops::ensure_repo` 等。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::discover::nested_repo_roots;
use crate::git_status::error::GitStatusError;
use crate::git_status::member_scope::{
    local_git_marker, member_git_env, resolve_member_root_for_path, same_canonical_dir,
};
use crate::git_status::security::resolve_allowed_path;

use super::exec::{run_lenient_envs, run_strict_envs};
use super::identity::{clean_identity, configured, missing_identity, write_identity};
use super::{codes, constants as c};

/// `git_ensure_repo` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EnsureRepoResponse {
    /// 本次是否新建了仓库（`false` = 已是仓库，幂等空操作）。
    pub initialized: bool,
    /// 仓库根的绝对路径。
    pub repo_root: String,
}

/// 提交身份写到哪里（§4.6：由用户选择，默认只写当前仓库）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitIdentityScope {
    /// `git config --local`，只影响这个仓库。
    Local,
    /// `git config --global`，影响本机所有仓库。
    Global,
}

/// 用户在身份引导里填写的提交身份。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitIdentityInput {
    pub name: String,
    pub email: String,
    pub scope: GitIdentityScope,
}

/// 域入口：用户点「启用版本管理」时把 `requested_root` 初始化为 git 仓库（建立 HEAD 基线）。
///
/// `identity` 为空时用用户已有的身份（全局 / 系统配置）；也没有时返回
/// `GIT_OPS_IDENTITY_MISSING`，且不创建 `.git`。
pub async fn ensure_repo(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    identity: Option<&GitIdentityInput>,
) -> Result<EnsureRepoResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_repo_at(&root, identity, &[]).await
}

pub(super) fn resolve_git_root(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, GitStatusError> {
    let resolved = resolve_allowed_path(requested_root, allowed_roots)?;
    match resolve_member_root_for_path(&resolved, allowed_roots) {
        Some(member) if same_canonical_dir(&resolved, &member) => Ok(member),
        Some(_) => Err(GitStatusError::new(
            crate::git_status::codes::REPO_ROOT_MISMATCH,
            format!(
                "git root {} is not an allowed repository root",
                resolved.display()
            ),
        )),
        None => Ok(resolved),
    }
}

/// 目录自身是否已是可读取的 Git 仓库（不向上穿透）。
async fn is_existing_repo(root: &Path) -> Result<bool, GitStatusError> {
    let Some(env) = member_git_env(root)? else {
        return Ok(false);
    };
    let envs = env.pairs();
    let out = run_lenient_envs(
        &[c::ARG_REV_PARSE, c::ARG_GIT_DIR],
        root,
        &envs,
        codes::INIT_FAILED,
        "rev-parse --git-dir",
    )
    .await?;
    Ok(out.exit_code == Some(0))
}

fn looks_like_bare_repo(root: &Path) -> bool {
    root.join("HEAD").is_file() && root.join("objects").is_dir() && root.join("refs").is_dir()
}

fn unreadable_local_marker(root: &Path) -> Result<Option<PathBuf>, GitStatusError> {
    match local_git_marker(root)? {
        Some(marker) => Ok(Some(marker)),
        None => Ok(None),
    }
}

fn inside_other_repo(root: &Path) -> bool {
    root.ancestors()
        .skip(1)
        .any(|dir| dir.join(c::GIT_DIR_NAME).exists())
}

fn write_default_excludes(root: &Path) -> Result<(), GitStatusError> {
    let file = root.join(c::GIT_DIR_NAME).join(c::INFO_EXCLUDE_RELPATH);
    let write = || -> std::io::Result<()> {
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut text = std::fs::read_to_string(&file).unwrap_or_default();
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        for pattern in c::DEFAULT_EXCLUDES {
            text.push_str(pattern);
            text.push('\n');
        }
        std::fs::write(&file, text)
    };
    write().map_err(|e| {
        GitStatusError::new(codes::INIT_FAILED, format!("write {}: {e}", file.display()))
    })
}

/// 用户点「启用版本管理」时把 `root` 初始化为仓库（建立 HEAD 基线）。
/// 已是仓库或位于别的仓库里则不 init。
///
/// 身份：`identity` 为空时用全局 / 系统配置里已有的身份；也没有时返回
/// `GIT_OPS_IDENTITY_MISSING`，且在 `git init` 之前返回，不留下半初始化的 `.git`。
/// `envs` 只供测试隔离全局配置，生产调用（[`ensure_repo`]）传空。
async fn ensure_repo_at(
    root: &Path,
    identity: Option<&GitIdentityInput>,
    envs: &[(&str, &str)],
) -> Result<EnsureRepoResponse, GitStatusError> {
    let repo_root = root.to_string_lossy().to_string();
    let untouched = EnsureRepoResponse {
        initialized: false,
        repo_root,
    };
    if is_existing_repo(root).await? {
        return Ok(untouched);
    }
    if let Some(marker) = unreadable_local_marker(root)? {
        return Err(GitStatusError::new(
            codes::EXISTING_REPO_UNREADABLE,
            format!(
                "existing Git metadata at {} could not be resolved; initialization was refused to protect repository history",
                marker.display()
            ),
        ));
    }
    if looks_like_bare_repo(root) {
        return Err(GitStatusError::new(
            codes::EXISTING_REPO_UNREADABLE,
            "existing bare Git repository could not be resolved; initialization was refused to protect repository history"
                .to_string(),
        ));
    }
    if inside_other_repo(root) || !nested_repo_roots(root).is_empty() {
        return Ok(untouched);
    }

    let provided = identity.map(clean_identity).transpose()?;
    if let (Some((name, email)), Some(GitIdentityScope::Global)) =
        (&provided, identity.map(|i| i.scope))
    {
        write_identity(root, c::ARG_GLOBAL, name, email, envs).await?;
    }
    if provided.is_none()
        && !(configured(root, c::CFG_USER_NAME_KEY, envs).await?
            && configured(root, c::CFG_USER_EMAIL_KEY, envs).await?)
    {
        return Err(missing_identity(
            "no git commit identity configured; ask the user for name and email",
        ));
    }

    run_strict_envs(&[c::ARG_INIT], root, envs, codes::INIT_FAILED, "init").await?;
    write_default_excludes(root)?;
    if let (Some((name, email)), Some(GitIdentityScope::Local)) =
        (&provided, identity.map(|i| i.scope))
    {
        write_identity(root, c::ARG_LOCAL, name, email, envs).await?;
    }
    run_strict_envs(
        &[c::ARG_ADD, c::ARG_ADD_ALL],
        root,
        envs,
        codes::ADD_FAILED,
        "add -A",
    )
    .await?;
    run_strict_envs(
        &[
            c::ARG_COMMIT,
            c::ARG_ALLOW_EMPTY,
            c::ARG_MESSAGE_FLAG,
            c::INITIAL_COMMIT_MESSAGE,
        ],
        root,
        envs,
        codes::COMMIT_FAILED,
        "initial commit",
    )
    .await?;

    Ok(EnsureRepoResponse {
        initialized: true,
        ..untouched
    })
}

#[cfg(test)]
#[path = "repo_tests.rs"]
mod tests;
