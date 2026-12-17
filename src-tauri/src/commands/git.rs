//! `git_*` 域命令（薄入口）与允许 git 操作的根边界（[`workspace_roots`]）。
//!
//! 仅做：取工作区边界 → 调 `commands::git_core` → 把域错误映射为 [`SerializableError`]。
//! git 执行 / 解析 / 安全校验全部下沉到 `git_status/`、`git_ops/` 域模块（R4）。

use std::path::{Path, PathBuf};

use crate::commands::error::SerializableError;
use crate::git_status::discover::nested_repo_roots;
use crate::git_status::error::GitStatusError;
use crate::storage::db::constants::{
    WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH,
};
use crate::storage::window_workspaces::persisted_active_uuid;
use crate::storage::workspace_runtime::WorkspaceRuntime;

// Tauri command 与按窗口取根边界只在 GUI 宿主编译；根边界与错误映射常驻。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub(crate) use command::window_allowed_roots;
#[cfg(feature = "gui")]
pub use command::*;

/// 允许 git 操作的工作区根（含被 Fork 进的对话工作树，不含子仓库），按项目运行时算：
///
/// - 普通本地工作区：仅活动工作区根；
/// - 联调组：全体本地成员根（不用组的兼容 `workspace.path` 代表整组）；
/// - 全局模式：已配置的 `projects_home`；
/// - SSH 工作区：无本机 Git 根。
///
/// 图形版传调用窗口的运行时（`load_for_window`），终端桥传 [`project_runtime`]。读取失败不致命
/// （best-effort）：仅记录日志并返回空边界。
pub(crate) fn workspace_roots(runtime: Result<WorkspaceRuntime, String>) -> Vec<PathBuf> {
    with_session_worktrees(roots_or_empty(runtime))
}

/// 终端桥用的项目运行时：指定项目 uuid；`None` 为持久化的当前项目（M6：不依赖窗口标签）。
/// 读 sqlite，阻塞 IO。
pub(crate) fn project_runtime(
    user_root: &Path,
    uuid: Option<&str>,
) -> Result<WorkspaceRuntime, String> {
    let active = match uuid {
        Some(uuid) => Some(uuid.to_owned()),
        None => persisted_active_uuid(user_root)?,
    };
    WorkspaceRuntime::load_for(user_root, active.as_deref())
}

/// 这些项目被 Fork 进的对话工作树：文件树与 Git 面板跟着那条对话切到工作树。
fn with_session_worktrees(roots: Vec<PathBuf>) -> Vec<PathBuf> {
    let worktrees = crate::git_worktree::session_roots_within(&roots);
    roots.into_iter().chain(worktrees).collect()
}

/// 工作区根加上其下的子仓库根：git 命令按最长前缀把文件归到所在的那个仓库。
pub(crate) fn with_nested_repos(roots: Vec<PathBuf>) -> Vec<PathBuf> {
    let nested: Vec<PathBuf> = roots
        .iter()
        .flat_map(|root| nested_repo_roots(root))
        .collect();
    roots.into_iter().chain(nested).collect()
}

fn roots_or_empty(runtime: Result<WorkspaceRuntime, String>) -> Vec<PathBuf> {
    match runtime {
        Ok(runtime) => git_allowed_roots(&runtime),
        Err(e) => {
            tracing::warn!(target: "git_status", "读取工作区运行时失败: {e}");
            Vec::new()
        }
    }
}

fn git_allowed_roots(runtime: &WorkspaceRuntime) -> Vec<PathBuf> {
    // SSH 工作区的 `path` 是远端 POSIX 路径，不能当成本机 git 根，也不得
    // 回落到 `projects_home`（否则会把本机目录误当成当前仓库，或把远端路径
    // 送进 canonicalize 后报 PATH_NOT_ALLOWED）。
    if runtime.active_kind == WORKSPACE_KIND_SSH {
        return Vec::new();
    }
    if runtime.active_kind == WORKSPACE_KIND_COMPOSITE {
        return runtime.composite_member_roots.clone();
    }
    if runtime.active_kind == WORKSPACE_KIND_LOCAL {
        if let Some(active) = &runtime.active_workspace {
            return vec![active.clone()];
        }
    }
    if runtime.projects_home_configured {
        return vec![runtime.projects_home.clone()];
    }
    Vec::new()
}

/// 把域错误映射为对外可序列化错误（保留 retryable 语义）。
pub(crate) fn to_serializable(e: GitStatusError) -> SerializableError {
    if e.retryable {
        SerializableError::retryable(e.code, e.message)
    } else {
        SerializableError::new(e.code, e.message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime(
        kind: &str,
        active: Option<&str>,
        projects_configured: bool,
        composite_local: Vec<&str>,
    ) -> WorkspaceRuntime {
        WorkspaceRuntime {
            projects_home: PathBuf::from("/projects"),
            projects_home_configured: projects_configured,
            active_workspace: active.map(PathBuf::from),
            active_kind: kind.to_string(),
            active_ssh_profile_id: (kind == WORKSPACE_KIND_SSH).then(|| "profile-1".into()),
            composite_member_roots: composite_local.into_iter().map(PathBuf::from).collect(),
            composite_remote_scopes: Vec::new(),
            composite_first_is_remote: false,
        }
    }

    #[test]
    fn ssh_workspace_has_no_local_git_roots() {
        let rt = runtime(WORKSPACE_KIND_SSH, Some("/home/wna"), true, Vec::new());
        assert!(git_allowed_roots(&rt).is_empty());
    }

    #[test]
    fn ssh_does_not_fall_back_to_projects_home() {
        let rt = runtime(WORKSPACE_KIND_SSH, Some("/home/wna"), true, Vec::new());
        assert_ne!(
            git_allowed_roots(&rt),
            vec![PathBuf::from("/projects")],
            "SSH 不得把 projects_home 当成本机 git 根"
        );
    }

    #[test]
    fn local_workspace_uses_active_root() {
        let rt = runtime(WORKSPACE_KIND_LOCAL, Some("/ws"), true, Vec::new());
        assert_eq!(git_allowed_roots(&rt), vec![PathBuf::from("/ws")]);
    }

    #[test]
    fn composite_uses_local_member_roots_only() {
        let rt = runtime(
            WORKSPACE_KIND_COMPOSITE,
            Some("/ws"),
            true,
            vec!["/ws/a", "/ws/b"],
        );
        assert_eq!(
            git_allowed_roots(&rt),
            vec![PathBuf::from("/ws/a"), PathBuf::from("/ws/b")]
        );
    }
}
