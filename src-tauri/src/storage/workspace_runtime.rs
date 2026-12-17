//! 从 `user.db` 加载工作区运行时状态并同步到 `FileSecurityGuard`。

use super::db::constants::{WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH};
use super::db::user_db_pool::with_user_db_as;
use super::db::{
    members_list, runtime_get, workspace_get, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
    RUNTIME_KEY_PROJECTS_HOME, RUNTIME_KEY_PROJECTS_HOME_CONFIGURED,
};
use super::paths_ext::default_projects_home;
use crate::security::fs_guard::FileSecurityGuard;
use std::path::{Path, PathBuf};

/// 工作区运行时快照（来自 `user.db`）。
#[derive(Debug, Clone)]
pub struct WorkspaceRuntime {
    pub projects_home: PathBuf,
    pub projects_home_configured: bool,
    pub active_workspace: Option<PathBuf>,
    /// 激活工作区类别（`WORKSPACE_KIND_LOCAL` / `WORKSPACE_KIND_SSH`）；
    /// 无激活工作区时为 local。
    pub active_kind: String,
    /// `active_kind == ssh` 时的 `ssh_profile.id`。
    pub active_ssh_profile_id: Option<String>,
    /// `active_kind == composite` 时的全体成员根路径（按 position 升序）；
    /// 仅包含本地成员；其余情况为空。
    pub composite_member_roots: Vec<PathBuf>,
    /// composite 中的 SSH 成员 `(profile_id, remote_root)`。
    pub composite_remote_scopes: Vec<(String, String)>,
    /// composite 排序第一项为 SSH 时为 true。此时其路径不能作为
    /// 本机 active_workspace/CWD。
    pub composite_first_is_remote: bool,
}

fn open_failed(error: rusqlite::Error) -> String {
    format!("open user.db: {error}")
}

// 连接借自 user.db 连接池：git 面板、终端、窗口文件边界按窗口高频取运行时，逐次新开库在大库
// 上每次要等数秒（12-09 Internal 卡死，慢开库 69% 落在这里）。闭包只读普通表，不改连接状态。
impl WorkspaceRuntime {
    #[track_caller]
    pub fn load(user_root: &Path) -> Result<Self, String> {
        with_user_db_as(
            user_root,
            |conn: &mut rusqlite::Connection| {
                let active_uuid = runtime_get(conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID)
                    .map_err(|e| format!("read active workspace: {e}"))?;
                Self::load_with(conn, active_uuid.as_deref())
            },
            open_failed,
        )
    }

    /// 以指定项目为活动项目加载（多窗口：某个窗口自己的项目）。
    #[track_caller]
    pub fn load_for(user_root: &Path, active_uuid: Option<&str>) -> Result<Self, String> {
        with_user_db_as(
            user_root,
            |conn: &mut rusqlite::Connection| Self::load_with(conn, active_uuid),
            open_failed,
        )
    }

    /// 调用窗口的运行时：已登记用窗口的项目，否则同 [`Self::load`]。
    #[track_caller]
    pub fn load_for_window(user_root: &Path, label: &str) -> Result<Self, String> {
        let active_uuid = super::window_workspaces::active_uuid_for(user_root, label)?;
        Self::load_for(user_root, active_uuid.as_deref())
    }

    fn load_with(conn: &rusqlite::Connection, active_uuid: Option<&str>) -> Result<Self, String> {
        let projects_home = runtime_get(conn, RUNTIME_KEY_PROJECTS_HOME)
            .map_err(|e| format!("read projects_home: {e}"))?
            .map(PathBuf::from)
            .unwrap_or_else(default_projects_home);
        let projects_home_configured = runtime_get(conn, RUNTIME_KEY_PROJECTS_HOME_CONFIGURED)
            .map_err(|e| format!("read projects_home configured: {e}"))?
            .is_some_and(|value| value == "1");
        let active_row = match active_uuid {
            Some(uuid) => {
                workspace_get(conn, uuid).map_err(|e| format!("lookup workspace: {e}"))?
            }
            None => None,
        };
        let (
            active_workspace,
            active_kind,
            active_ssh_profile_id,
            composite_member_roots,
            composite_remote_scopes,
            composite_first_is_remote,
        ) = match active_row {
            Some(row) => {
                let mut local_roots = Vec::new();
                let mut remote_scopes = Vec::new();
                let mut first_is_remote = false;
                let mut ordered_first_path = None;
                if row.kind == WORKSPACE_KIND_COMPOSITE {
                    for member in members_list(conn, &row.uuid)
                        .map_err(|e| format!("list composite members: {e}"))?
                    {
                        let workspace = workspace_get(conn, &member.member_uuid)
                            .map_err(|e| format!("lookup composite member: {e}"))?
                            .ok_or_else(|| {
                                format!(
                                    "composite member workspace missing: {}",
                                    member.member_uuid
                                )
                            })?;
                        if member.position == 0 {
                            ordered_first_path = Some(member.member_path.clone());
                            first_is_remote = workspace.kind == WORKSPACE_KIND_SSH;
                        }
                        if workspace.kind == WORKSPACE_KIND_SSH {
                            let profile_id = workspace.ssh_profile_id.ok_or_else(|| {
                                format!("SSH member missing profile: {}", workspace.uuid)
                            })?;
                            remote_scopes.push((
                                profile_id,
                                member.member_path.to_string_lossy().to_string(),
                            ));
                        } else {
                            local_roots.push(member.member_path);
                        }
                    }
                }
                (
                    ordered_first_path.or(Some(row.path)),
                    row.kind,
                    row.ssh_profile_id,
                    local_roots,
                    remote_scopes,
                    first_is_remote,
                )
            }
            None => (
                None,
                WORKSPACE_KIND_LOCAL.to_string(),
                None,
                Vec::new(),
                Vec::new(),
                false,
            ),
        };
        Ok(Self {
            projects_home,
            projects_home_configured,
            active_workspace,
            active_kind,
            active_ssh_profile_id,
            composite_member_roots,
            composite_remote_scopes,
            composite_first_is_remote,
        })
    }

    /// 激活工作区是否为 SSH 远程项目。
    pub fn is_remote(&self) -> bool {
        self.active_kind == WORKSPACE_KIND_SSH
    }

    pub fn workspace_root(&self) -> Option<PathBuf> {
        if !self.projects_home_configured {
            return None;
        }
        self.active_workspace
            .clone()
            .or_else(|| Some(self.projects_home.clone()))
    }
}

/// 各窗口登记项目的本地根与 SSH 作用域（并入 `fs_guard` 的界面侧白名单）。
///
/// 读取失败的项目只记日志跳过：宁可该窗口的文件树报无权限，也不能让一个坏项目
/// 阻塞其它窗口的项目切换。
pub fn window_scopes(user_root: &Path) -> (Vec<PathBuf>, Vec<(String, String)>) {
    let mut roots = Vec::new();
    let mut remote = Vec::new();
    for uuid in super::window_workspaces::assigned_uuids() {
        let runtime = match WorkspaceRuntime::load_for(user_root, Some(&uuid)) {
            Ok(runtime) => runtime,
            Err(error) => {
                tracing::warn!(workspace_uuid = %uuid, "window workspace scope: {error}");
                continue;
            }
        };
        if !runtime.projects_home_configured {
            continue;
        }
        if runtime.is_remote() {
            if let (Some(profile_id), Some(root)) =
                (&runtime.active_ssh_profile_id, &runtime.active_workspace)
            {
                remote.push((profile_id.clone(), root.to_string_lossy().to_string()));
            }
        } else if runtime.active_kind == WORKSPACE_KIND_COMPOSITE {
            roots.extend(runtime.composite_member_roots);
            remote.extend(runtime.composite_remote_scopes);
        } else if let Some(root) = runtime.active_workspace {
            roots.push(root);
        }
    }
    (roots, remote)
}

/// 将运行时工作区状态应用到 `FileSecurityGuard`。
///
/// 远程工作区的 `path` 是**远端**绝对路径，不能进入本地 allowlist / CWD——
/// 本地侧视为"无激活工作区"（CWD 落 projects_home），远端访问边界改由
/// `set_remote_scope` 的 `(profile_id, remote_root)` 白名单约束（SEC1）。
pub fn apply_workspace_to_guard(guard: &mut FileSecurityGuard, runtime: &WorkspaceRuntime) {
    if !runtime.projects_home_configured {
        guard.set_workspace_runtime(runtime.projects_home.clone(), None, false);
        guard.set_active_composite_roots(Vec::new());
        guard.set_active_composite_remote_scopes(Vec::new());
        guard.set_remote_scope(None);
        return;
    }
    if runtime.is_remote() {
        guard.set_workspace_runtime(
            runtime.projects_home.clone(),
            None,
            runtime.projects_home_configured,
        );
        guard.set_active_composite_roots(Vec::new());
        guard.set_active_composite_remote_scopes(Vec::new());
        guard.set_remote_scope(
            match (&runtime.active_ssh_profile_id, &runtime.active_workspace) {
                (Some(profile_id), Some(root)) => {
                    Some((profile_id.clone(), root.to_string_lossy().to_string()))
                }
                _ => None,
            },
        );
    } else {
        // composite 排序第一项可能在 SSH：其远端 POSIX 路径不能注入
        // 本机 CWD；文件树的远端分流由 composite_remote_scopes 决定。
        let local_active = if runtime.active_kind == WORKSPACE_KIND_COMPOSITE
            && runtime.composite_first_is_remote
        {
            None
        } else {
            runtime.active_workspace.clone()
        };
        guard.set_workspace_runtime(
            runtime.projects_home.clone(),
            local_active,
            runtime.projects_home_configured,
        );
        guard.set_active_composite_roots(runtime.composite_member_roots.clone());
        guard.set_active_composite_remote_scopes(runtime.composite_remote_scopes.clone());
        guard.set_remote_scope(None);
    }
}
