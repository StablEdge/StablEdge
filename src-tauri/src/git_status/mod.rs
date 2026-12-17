//! `git_status` 域：为文件树 diff 徽标提供 git 工作区改动状态，并为编辑器行号槽
//! diff 提供文件的 HEAD 基线内容。
//!
//! 分层（`docs/工程化强制性要求.md` R4 / SEC1）：
//! - [`constants`]：字面量与阈值单一来源；
//! - [`codes`]：错误码单一来源；
//! - [`security`]：前端传入路径的 canonicalize + 工作区边界校验；
//! - [`exec`]：共享 git 子进程执行器（固定参数白名单、超时、stderr 截断）；
//! - [`status`]：`--porcelain=v1 -z` 工作区状态编排；
//! - [`parser`]：porcelain 解析为绝对路径变更列表；
//! - [`baseline`]：`git show HEAD:<path>` 取文件 HEAD 基线内容；
//! - [`forge`]：远端地址解析、托管平台识别与脱敏；
//! - [`remotes`]：远端列表与当前分支上游 / 领先 / 落后；
//! - [`op_state`]：合并中 / 有冲突 / 外部操作进行中（§4.8.2）；
//! - [`status_cache`]：`git_status` 命令的单飞 + 短 TTL 缓存与加载并发上限。
//!
//! 命令层（`commands/git.rs`）只做"取边界 → 调域入口 → 映射错误"。

mod baseline;
pub mod codes;
mod constants;
pub(crate) mod discover;
pub mod error;
pub(crate) mod exec;
pub mod forge;
mod forge_constants;
pub(crate) mod member_scope;
pub mod op_state;
mod parser;
pub mod remotes;
pub(crate) mod security;
mod status;
pub(crate) mod status_cache;
mod throttle_constants;

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use error::GitStatusError;
use op_state::{GitExternalOp, GitOperation};
use remotes::{GitRemoteInfo, GitTracking};

/// 单个文件的 git 变更类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
}

/// 单个文件的 git 变更（路径为绝对路径，前端不做拼接）。
#[derive(Debug, Clone, Serialize, Type)]
pub struct GitChange {
    pub path: String,
    pub status: GitChangeKind,
    /// 工作区文件的最后修改时间（Unix 毫秒）；已删除或取不到时为 `None`。
    /// 提交弹窗据此按「今天 / 近 7 天 / 更早」分组。
    pub mtime_ms: Option<u64>,
}

/// git 状态响应。字段保持 snake_case（与 `WorkspaceStateResponse` 等既有
/// 文件域 DTO 一致，前端按 snake_case 消费）。
#[derive(Debug, Clone, Serialize, Type)]
pub struct GitStatusResponse {
    /// 请求目录是否在 git 仓库内。
    pub is_repo: bool,
    /// 仓库根的绝对路径（`is_repo = true` 时有值）。
    pub repo_root: Option<String>,
    /// 当前分支；detached HEAD 或尚无分支时为 `None`。
    pub branch: Option<String>,
    /// 当前仓库生效的 `git config user.name`（local 优先、global 兜底）。
    pub user_name: Option<String>,
    /// 当前仓库生效的 `git config user.email`。
    pub user_email: Option<String>,
    /// 是否配置了至少一个 remote。
    pub has_remote: bool,
    /// 远端列表（托管平台 + 已脱敏地址，不含凭据）。
    pub remotes: Vec<GitRemoteInfo>,
    /// 当前分支与上游的跟踪关系（只读本地 refs，不触网）。
    pub tracking: GitTracking,
    /// 当前提交的完整提交号（CI 状态按它查询）；空仓库为 `None`。
    pub head_commit: Option<String>,
    /// 游离 HEAD 时的短提交号；在分支上时为 `None`。
    pub head_short: Option<String>,
    /// 工作区改动列表。
    pub changes: Vec<GitChange>,
    /// 仓库进行中状态（合并中 / 有冲突 / 外部操作，§4.8.2）。
    pub operation: GitOperation,
    /// `operation = external` 时的操作种类。
    pub external_op: Option<GitExternalOp>,
    /// 未合并（冲突）文件的绝对路径。
    pub conflicts: Vec<String>,
    /// 不可用原因（如 `git_not_found`）；正常时为 `None`。
    pub unavailable_reason: Option<String>,
    /// 请求目录是工作区根时，其下发现的子仓库根；其余情况为空。
    pub nested_repo_roots: Vec<String>,
}

/// 仓库展示元数据（best-effort，失败字段取空值）。
#[derive(Debug, Clone, Default)]
pub struct RepoMeta {
    pub branch: Option<String>,
    pub user_name: Option<String>,
    pub user_email: Option<String>,
    pub remotes: Vec<GitRemoteInfo>,
    pub tracking: GitTracking,
    pub head_commit: Option<String>,
    pub head_short: Option<String>,
}

/// 文件级 git 基线（HEAD 版本内容），供编辑器行号槽 diff 对照。
#[derive(Debug, Clone, Serialize, Type)]
pub struct GitBaselineResponse {
    /// 文件在 HEAD 中是否有版本（false = 非仓库 / git 不可用 / 未跟踪）。
    pub found: bool,
    /// 文件在 HEAD 的文本内容（`found = false` 时为空串）。
    pub content: String,
}

impl GitBaselineResponse {
    /// 无基线（非仓库 / git 不可用 / 未被 HEAD 跟踪）。
    pub fn absent() -> Self {
        Self {
            found: false,
            content: String::new(),
        }
    }

    /// 命中 HEAD 基线。
    pub fn found(content: String) -> Self {
        Self {
            found: true,
            content,
        }
    }
}

impl GitStatusResponse {
    /// 目录不在任何 git 仓库内（正常态，非错误）。
    pub fn not_a_repo() -> Self {
        Self {
            is_repo: false,
            repo_root: None,
            branch: None,
            user_name: None,
            user_email: None,
            has_remote: false,
            remotes: Vec::new(),
            tracking: GitTracking::default(),
            head_commit: None,
            head_short: None,
            changes: Vec::new(),
            operation: GitOperation::None,
            external_op: None,
            conflicts: Vec::new(),
            unavailable_reason: None,
            nested_repo_roots: Vec::new(),
        }
    }

    /// git 能力不可用（如不在 PATH）。
    pub fn unavailable(reason: &str) -> Self {
        Self {
            unavailable_reason: Some(reason.to_string()),
            ..Self::not_a_repo()
        }
    }

    /// 仓库内的成功状态。
    pub fn repo(repo_root: String, meta: RepoMeta, changes: Vec<GitChange>) -> Self {
        Self {
            is_repo: true,
            repo_root: Some(repo_root),
            branch: meta.branch,
            user_name: meta.user_name,
            user_email: meta.user_email,
            has_remote: !meta.remotes.is_empty(),
            remotes: meta.remotes,
            tracking: meta.tracking,
            head_commit: meta.head_commit,
            head_short: meta.head_short,
            changes,
            operation: GitOperation::None,
            external_op: None,
            conflicts: Vec::new(),
            unavailable_reason: None,
            nested_repo_roots: Vec::new(),
        }
    }
}

/// 域入口：校验 `requested_root` 落在 `allowed_roots` 内后，加载 git 状态。
///
/// 越权 / 非法路径返回 [`GitStatusError`]；git 不存在 / 非仓库返回
/// `is_repo = false` 的正常响应。
pub async fn load_git_status(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitStatusResponse, GitStatusError> {
    let root = security::resolve_allowed_path(requested_root, allowed_roots)?;
    status::load_status(&root).await
}

/// 同 [`load_git_status`]，但同一仓库并发请求只加载一次、短时间内复用结果（见
/// [`status_cache`]）。只给前端 `git_status` 命令用；写后立即读的调用方用不缓存的版本。
pub async fn load_git_status_cached(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitStatusResponse, GitStatusError> {
    let root = security::resolve_allowed_path(requested_root, allowed_roots)?;
    let load_root = root.clone();
    status_cache::global()
        .get_or_load(&root, move || async move {
            status::load_status(&load_root).await
        })
        .await
}

/// 域入口：校验 `requested_file` 落在 `allowed_roots` 内后，加载其 HEAD 基线内容。
///
/// 越权 / 不存在的文件返回 [`GitStatusError`]；非仓库 / git 不可用 / 未跟踪
/// 返回 `found = false` 的正常响应。
pub async fn load_git_baseline(
    requested_file: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitBaselineResponse, GitStatusError> {
    let file = security::resolve_allowed_path(requested_file, allowed_roots)?;
    let member =
        member_scope::resolve_member_root_for_path(&file, allowed_roots).ok_or_else(|| {
            GitStatusError::new(
                codes::PATH_NOT_ALLOWED,
                "请求的文件不在允许的工作区范围内".to_string(),
            )
        })?;
    baseline::load_baseline(&file, &member).await
}
