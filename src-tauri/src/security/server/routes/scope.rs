//! `/secure/config/scope` 路由。

use super::super::SecurityState;
use crate::security::thread_scope::ThreadScope;
use crate::security::user_config::AccessScope;
use crate::storage::db::constants::{
    WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH,
};
use crate::terminal::TerminalShellKind;
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};

/// 路径风格：Windows 反斜杠。
const PATH_STYLE_BACKSLASH: &str = "backslash";
/// 路径风格：POSIX 正斜杠。
const PATH_STYLE_SLASH: &str = "slash";
/// 成员默认 shell 方言：PowerShell（Windows）。
const MEMBER_SHELL_POWERSHELL: &str = "powershell";
/// 成员默认 shell 方言：bash（macOS / Linux / SSH 远端）。
const MEMBER_SHELL_BASH: &str = "bash";

#[derive(Deserialize)]
pub(crate) struct ScopeQuery {
    /// 可选 thread 上下文：带上时按该 thread 绑定的 workspace 解析
    /// default_cwd / active_workspace / 成员清单（硬前置 D6）。
    thread_id: Option<String>,
}

/// 联调组成员条目（scope 响应；prompt 协议一步到位，P2 开放 SSH 成员时
/// 结构不变，仅 `kind` / `os` 取值变化）。
#[derive(Serialize)]
pub(crate) struct ScopeMemberEntry {
    name: String,
    path: String,
    /// 成员类别：`local` / `ssh`（P0 恒为 local）。
    kind: String,
    /// 成员 OS：`windows` / `macos` / `linux`（本地成员 = 宿主 OS）。
    os: String,
    /// 路径风格：`backslash` / `slash`（由 os 推导）。
    path_style: String,
    /// shell 方言：`powershell` / `bash`（由 os 推导）。
    shell: String,
    role_description: String,
}

#[derive(Serialize)]
pub(crate) struct AccessScopeResponse {
    /// 带 thread 上下文且该对话在工作树里时才有。
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree: Option<ScopeWorktree>,
    scope: String,
    allowed_paths: Vec<String>,
    workspace_paths: Vec<String>,
    default_cwd: String,
    /// 当前**实际生效**的受保护产品目录（已扣除被插件创建模式授予整体覆盖的软保护根）。
    product_blocked: Vec<String>,
    projects_home: String,
    active_workspace: Option<String>,
    /// 激活工作区类别：`local` / `ssh` / `composite`（无激活工作区时为 `local`）。
    workspace_kind: String,
    /// `workspace_kind == "composite"` 时的联调组名称。
    workspace_name: Option<String>,
    /// `workspace_kind == "composite"` 时按 position 排序的平级成员清单。
    workspace_members: Vec<ScopeMemberEntry>,
    /// `workspace_kind == "ssh"` 时的远端项目根（POSIX 绝对路径）。
    remote_root: Option<String>,
    /// `workspace_kind == "ssh"` 时的远端 OS（`uname -s` 首行，如 `Linux`）；
    /// 连接未建立 / 探测未完成时为 `None`。
    remote_os: Option<String>,
    /// 用户在「设置 > 系统」中选择的当前默认 shell。
    default_shell: TerminalShellKind,
}

/// 对话所在的会话级工作树。执行落在哪里只能靠这里告诉模型（系统提示里的项目路径不变）：
/// sidecar 把它写进 head 的 `scope`，进出工作树就是 scope 变化。
#[derive(Serialize)]
pub(crate) struct ScopeWorktree {
    branch: String,
    base: String,
    /// 原项目根（对话作用域里的项目路径）。
    origin_root: String,
    /// 工作树里与原项目根对应的目录。
    project_root: String,
}

fn session_worktree(thread_id: Option<&str>) -> Option<ScopeWorktree> {
    let overlay = crate::git_worktree::session(thread_id?)?;
    Some(ScopeWorktree {
        branch: overlay.branch.clone(),
        base: overlay.base.clone(),
        origin_root: overlay.origin_root.to_string_lossy().into_owned(),
        project_root: overlay.project_root.to_string_lossy().into_owned(),
    })
}

/// 本地成员的环境元数据（宿主 OS 推导）。
fn host_member_env() -> (&'static str, &'static str, &'static str) {
    if cfg!(windows) {
        (
            std::env::consts::OS,
            PATH_STYLE_BACKSLASH,
            MEMBER_SHELL_POWERSHELL,
        )
    } else {
        (std::env::consts::OS, PATH_STYLE_SLASH, MEMBER_SHELL_BASH)
    }
}

async fn member_entries(state: &SecurityState, scope: &ThreadScope) -> Vec<ScopeMemberEntry> {
    let ThreadScope::Composite { members, .. } = scope else {
        return Vec::new();
    };
    let mut entries = Vec::with_capacity(members.len());
    for m in members {
        let (os, path_style, shell) = if m.kind == WORKSPACE_KIND_SSH {
            let detected = match m.ssh_profile_id.as_deref() {
                Some(profile_id) => state.remote.cached_os(profile_id).await,
                None => None,
            };
            let detected = detected.unwrap_or_else(|| "unknown".to_string());
            let os = match detected.to_lowercase().as_str() {
                "darwin" => "macos".to_string(),
                "linux" => "linux".to_string(),
                value if value.contains("windows") || value.contains("mingw") => {
                    "windows".to_string()
                }
                _ => "unknown".to_string(),
            };
            (os, PATH_STYLE_SLASH, MEMBER_SHELL_BASH)
        } else {
            let (os, path_style, shell) = host_member_env();
            (os.to_string(), path_style, shell)
        };
        entries.push(ScopeMemberEntry {
            name: m.name.clone(),
            path: m.path.to_string_lossy().to_string(),
            kind: m.kind.clone(),
            os,
            path_style: path_style.to_string(),
            shell: shell.to_string(),
            role_description: m.role_description.clone(),
        });
    }
    entries
}

/// `GET /secure/config/scope` — 查询当前访问权限范围（可带 thread 上下文）。
pub(crate) async fn get_access_scope(
    State(state): State<SecurityState>,
    Query(query): Query<ScopeQuery>,
) -> Json<AccessScopeResponse> {
    let thread_scope = if let Some(thread_id) = query.thread_id.as_deref() {
        let resolver = {
            let guard = state.fs_guard.read().await;
            guard.thread_scope_resolver()
        };
        Some(resolver.resolve_async(thread_id).await)
    } else {
        None
    };
    let guard = state.fs_guard.read().await;
    let scope = match guard.access_scope_for_thread(query.thread_id.as_deref()) {
        AccessScope::Restricted => "restricted",
        AccessScope::Full => "full",
    };
    let allowed: Vec<String> = guard
        .allowed_roots_for_thread(query.thread_id.as_deref())
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let workspace: Vec<String> = guard
        .workspace_paths()
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let blocked: Vec<String> = guard
        .product_blocked()
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let workspace_configured = guard.projects_home_configured();
    // per-thread 上下文：default_cwd / active_workspace 按 thread 绑定解析。
    let mut cwd = if guard.has_cwd_context(query.thread_id.as_deref()) {
        guard
            .logical_cwd_for_thread(query.thread_id.as_deref())
            .to_string_lossy()
            .to_string()
    } else {
        String::new()
    };
    let projects_home = if workspace_configured {
        guard.projects_home().to_string_lossy().to_string()
    } else {
        String::new()
    };
    let global_active_workspace = guard
        .active_workspace()
        .map(|p| p.to_string_lossy().to_string());
    let remote_scope = guard.remote_scope().cloned();
    drop(guard);
    let (default_shell, _) = crate::terminal::settings::resolve_shell(&state.user_root(), None);

    // thread 绑定优先；Unknown / 未带 thread_id 时回落全局激活状态。
    let (workspace_kind, workspace_name, workspace_members, active_workspace, remote) =
        match thread_scope.as_deref() {
            Some(scope @ ThreadScope::Composite { name, .. }) => {
                let first = scope.default_member();
                if let Some(member) = first {
                    cwd = member.path.to_string_lossy().to_string();
                }
                (
                    WORKSPACE_KIND_COMPOSITE.to_string(),
                    Some(name.clone()),
                    member_entries(&state, scope).await,
                    first.map(|m| m.path.to_string_lossy().to_string()),
                    None,
                )
            }
            Some(ThreadScope::Local { root }) => (
                WORKSPACE_KIND_LOCAL.to_string(),
                None,
                Vec::new(),
                Some(root.to_string_lossy().to_string()),
                None,
            ),
            Some(ThreadScope::Global) => (
                WORKSPACE_KIND_LOCAL.to_string(),
                None,
                Vec::new(),
                None,
                None,
            ),
            Some(ThreadScope::Remote { profile_id, root }) => {
                cwd = root.clone();
                (
                    WORKSPACE_KIND_SSH.to_string(),
                    None,
                    Vec::new(),
                    Some(root.clone()),
                    Some((profile_id.clone(), root.clone())),
                )
            }
            Some(ThreadScope::Unknown) | None => (
                match remote_scope {
                    Some(_) => WORKSPACE_KIND_SSH.to_string(),
                    None => WORKSPACE_KIND_LOCAL.to_string(),
                },
                None,
                Vec::new(),
                global_active_workspace,
                remote_scope,
            ),
        };
    let (remote_root, remote_os) = match remote {
        Some((profile_id, root)) => {
            let os = state.remote.cached_os(&profile_id).await;
            (Some(root), os)
        }
        None => (None, None),
    };

    Json(AccessScopeResponse {
        worktree: session_worktree(query.thread_id.as_deref()),
        scope: scope.to_string(),
        allowed_paths: allowed,
        workspace_paths: workspace,
        default_cwd: cwd,
        product_blocked: blocked,
        projects_home,
        active_workspace,
        workspace_kind,
        workspace_name,
        workspace_members,
        remote_root,
        remote_os,
        default_shell,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// sidecar `scope_hint._WORKTREE_FIELDS` 读取的字段；两端改名必须同步。
    const SIDECAR_WORKTREE_FIELDS: [&str; 4] = ["branch", "base", "origin_root", "project_root"];

    fn response(worktree: Option<ScopeWorktree>) -> serde_json::Value {
        serde_json::to_value(AccessScopeResponse {
            worktree,
            scope: String::new(),
            allowed_paths: Vec::new(),
            workspace_paths: Vec::new(),
            default_cwd: String::new(),
            product_blocked: Vec::new(),
            projects_home: String::new(),
            active_workspace: None,
            workspace_kind: WORKSPACE_KIND_LOCAL.to_string(),
            workspace_name: None,
            workspace_members: Vec::new(),
            remote_root: None,
            remote_os: None,
            default_shell: TerminalShellKind::PowerShell,
        })
        .expect("serialize scope response")
    }

    #[test]
    fn session_worktree_fields_match_the_sidecar() {
        let thread = "thread-scope-route-worktree-test";
        let root = std::path::PathBuf::from("origin-root");
        let wt = std::path::PathBuf::from("worktree-root");
        crate::git_worktree::set_session_for_test(
            thread,
            Some(crate::git_worktree::WorktreeOverlay {
                parent_thread_id: thread.into(),
                origin_root: root.clone(),
                project_root: wt.clone(),
                worktree_dir: wt.clone(),
                repo_root: root.clone(),
                branch: "stabledge/x".into(),
                base: "base-sha".into(),
                session_thread_id: Some(thread.into()),
            }),
        );
        let worktree = session_worktree(Some(thread));
        crate::git_worktree::set_session_for_test(thread, None);

        let value = response(worktree);
        let fields = value["worktree"].as_object().expect("worktree object");
        let mut keys: Vec<&str> = fields.keys().map(String::as_str).collect();
        keys.sort_unstable();
        let mut expected = SIDECAR_WORKTREE_FIELDS.to_vec();
        expected.sort_unstable();
        assert_eq!(keys, expected);
        assert_eq!(fields["branch"], "stabledge/x");
        assert_eq!(fields["base"], "base-sha");
        assert_eq!(fields["origin_root"], root.to_string_lossy().as_ref());
        assert_eq!(fields["project_root"], wt.to_string_lossy().as_ref());
    }

    #[test]
    fn worktree_is_omitted_without_a_session_or_thread() {
        assert!(session_worktree(None).is_none());
        assert!(session_worktree(Some("thread-scope-route-no-session")).is_none());
        let value = response(None);
        assert!(value.get("worktree").is_none());
    }
}
