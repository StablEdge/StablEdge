//! Terminal 工作区命令（薄入口）。
//!
//! 前端工作区 TerminalPanel 经这些 command 操作 terminal session：列出（含
//! agent 创建的与用户创建的两类）、用户手动新建、读取输出、写入、关闭。
//! actor 恒为 [`TerminalOwner::User`]——用户可观察 / 输入 / 关闭 agent 会话，
//! 也可完全控制自己创建的会话；agent 会话的"写/关需授权"边界由 Security
//! Gateway 侧（actor=Agent）执行，不在本入口。

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::exec_live::{read_live, LiveOutputChunk};
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::{
    constants::{WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_SSH},
    open_user_db, workspace_get,
};
use crate::storage::window_workspaces::{self, active_row_for};
use crate::storage::workspace_composite::composite_members;
use crate::storage::workspace_runtime::WorkspaceRuntime;
use crate::terminal::{
    constants::{
        TERMINAL_GRID_MAX, TERMINAL_GRID_MIN, TERMINAL_INITIAL_COLS_DEFAULT,
        TERMINAL_INITIAL_ROWS_DEFAULT,
    },
    history::{self, RecordTerminalCommand, TerminalCommandHistoryRow},
    CreateParams, RemoteTerminalTarget, TerminalChunk, TerminalKind, TerminalOwner,
    TerminalReadResult, TerminalSessionInfo, TerminalShellKind,
};
use tauri::{State, Window};

pub mod codes {
    pub const TERMINAL_HISTORY_FAILED: &str = "TERMINAL_HISTORY_FAILED";
    pub const TERMINAL_OP_FAILED: &str = "TERMINAL_OP_FAILED";
}

fn term_err(op: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::TERMINAL_OP_FAILED, format!("{op}: {e}"))
}

fn history_err(op: &str, error: history::TerminalHistoryError) -> SerializableError {
    tracing::warn!(cmd = op, error = %error, "terminal history command failed");
    SerializableError::new(codes::TERMINAL_HISTORY_FAILED, format!("{op}: {error}"))
}

/// 列出全部 session（agent + user，含已结束未清理的）。
#[tauri::command]
#[specta::specta]
pub async fn terminal_list(state: State<'_, AppState>) -> CommandResult<Vec<TerminalSessionInfo>> {
    Ok(state.terminal.list().await)
}

/// 用户手动新建一个常驻 terminal session。
///
/// `command` 为空时只起 shell 等待输入（交互式）；`cwd` 固定取工作区 CWD。
/// 激活工作区为 SSH 远程项目时，session 落到远端 shell（后端为 SSH channel，
/// cwd 为远端项目根；本地 `cwd` 仅作 session 日志锚点）。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // IPC 形参即前端契约；state / window 为注入参数。
pub async fn terminal_create(
    state: State<'_, AppState>,
    window: Window,
    command: Option<String>,
    shell: Option<TerminalShellKind>,
    shell_command_line: Option<String>,
    member_workspace_uuid: Option<String>,
    rows: Option<u16>,
    cols: Option<u16>,
) -> CommandResult<TerminalSessionInfo> {
    let initial_rows = rows
        .unwrap_or(TERMINAL_INITIAL_ROWS_DEFAULT)
        .clamp(TERMINAL_GRID_MIN, TERMINAL_GRID_MAX);
    let initial_cols = cols
        .unwrap_or(TERMINAL_INITIAL_COLS_DEFAULT)
        .clamp(TERMINAL_GRID_MIN, TERMINAL_GRID_MAX);
    let (resolved_cwd, kind, remote) = match member_workspace_uuid {
        Some(member_uuid) => {
            resolve_composite_member_target(state.inner(), window.label(), &member_uuid)?
        }
        None if window_workspaces::lookup(window.label()).is_some() => {
            window_terminal_target(state.inner(), window.label())?
        }
        None => {
            let (resolved_cwd, remote_scope) = {
                let guard = state.fs_guard.read().await;
                (guard.cwd_for_thread(None), guard.remote_scope().cloned())
            };
            match remote_scope {
                Some((profile_id, remote_root)) => (
                    resolved_cwd,
                    TerminalKind::Ssh,
                    Some(RemoteTerminalTarget {
                        profile_id,
                        cwd: remote_root,
                    }),
                ),
                None => (resolved_cwd, TerminalKind::Local, None),
            }
        }
    };
    // macOS / Linux 只支持本地 Bash：PowerShell / CMD 是 Windows 专属，非 Windows
    // 平台一律强制 Bash 并丢弃 Windows shell command line，避免前端误传
    // `power_shell` / `cmd` 时去起不存在的 `powershell.exe` / `cmd.exe` 导致
    // 「创建终端无效」。Windows 上尊重前端选择（缺省回退平台默认）。
    let (shell, shell_command_line) = if cfg!(target_os = "windows") {
        (
            shell.unwrap_or_else(TerminalShellKind::default_for_platform),
            shell_command_line,
        )
    } else {
        (TerminalShellKind::Bash, None)
    };
    let info = state
        .terminal
        .create_sized(
            CreateParams {
                owner: TerminalOwner::User,
                kind,
                // `shell` 已在上方按平台收敛为具体值（非 Windows 强制 Bash），
                // 此处不再回退平台默认。
                shell,
                shell_command_line,
                command: command.unwrap_or_default(),
                cwd: resolved_cwd,
                remote,
            },
            initial_rows,
            initial_cols,
        )
        .await
        .map_err(|e| term_err("create", e))?;
    Ok(info)
}

type TerminalTarget = (
    std::path::PathBuf,
    TerminalKind,
    Option<RemoteTerminalTarget>,
);

/// 已登记窗口按自己的项目起终端；口径同 `fs_guard::cwd_for_thread(None)` +
/// `remote_scope()`（那两者只反映最近聚焦窗口的项目）。
fn window_terminal_target(state: &AppState, label: &str) -> CommandResult<TerminalTarget> {
    let runtime = WorkspaceRuntime::load_for_window(&state.user_root(), label)
        .map_err(|error| term_err("resolve window workspace", error))?;
    if !runtime.projects_home_configured {
        return Ok((state.user_root(), TerminalKind::Local, None));
    }
    if runtime.is_remote() {
        let remote = match (runtime.active_ssh_profile_id, &runtime.active_workspace) {
            (Some(profile_id), Some(root)) => Some(RemoteTerminalTarget {
                profile_id,
                cwd: root.to_string_lossy().to_string(),
            }),
            _ => None,
        };
        let kind = if remote.is_some() {
            TerminalKind::Ssh
        } else {
            TerminalKind::Local
        };
        return Ok((runtime.projects_home, kind, remote));
    }
    let first_is_remote =
        runtime.active_kind == WORKSPACE_KIND_COMPOSITE && runtime.composite_first_is_remote;
    let cwd = runtime
        .active_workspace
        .filter(|_| !first_is_remote)
        .unwrap_or(runtime.projects_home);
    Ok((cwd, TerminalKind::Local, None))
}

fn resolve_composite_member_target(
    state: &AppState,
    label: &str,
    member_uuid: &str,
) -> CommandResult<TerminalTarget> {
    let active = active_row_for(&state.user_root(), label)
        .map_err(|error| term_err("resolve active workspace", error))?
        .filter(|workspace| workspace.kind == WORKSPACE_KIND_COMPOSITE)
        .ok_or_else(|| {
            term_err(
                "create",
                "member target requires an active composite workspace",
            )
        })?;
    let member = composite_members(&state.user_root(), &active.uuid)
        .map_err(|error| term_err("resolve composite members", error))?
        .into_iter()
        .find(|member| member.member_uuid == member_uuid)
        .ok_or_else(|| {
            term_err(
                "create",
                "terminal member is not part of the active composite",
            )
        })?;
    let conn = open_user_db(&state.user_root()).map_err(|error| term_err("open user db", error))?;
    let workspace = workspace_get(&conn, &member.member_uuid)
        .map_err(|error| term_err("resolve terminal member", error))?
        .ok_or_else(|| term_err("create", "terminal member workspace is missing"))?;
    if workspace.kind == WORKSPACE_KIND_SSH {
        let profile_id = workspace
            .ssh_profile_id
            .ok_or_else(|| term_err("create", "SSH terminal member has no profile"))?;
        let remote_root = workspace.path.to_string_lossy().to_string();
        return Ok((
            workspace.path,
            TerminalKind::Ssh,
            Some(RemoteTerminalTarget {
                profile_id,
                cwd: remote_root,
            }),
        ));
    }
    Ok((workspace.path, TerminalKind::Local, None))
}

/// 读取某个 session 的当前状态与输出尾部（前端轮询用）。
#[tauri::command]
#[specta::specta]
pub async fn terminal_read(
    state: State<'_, AppState>,
    shell_id: String,
) -> CommandResult<TerminalReadResult> {
    state
        .terminal
        .read(&shell_id)
        .await
        .map_err(|e| term_err("read", e))
}

/// 读取从 `from_cursor` 起的原始字节增量（base64），供前端 xterm.js 渲染。
/// `wait_ms > 0` 时基于 session Notify 阻塞到有输出、终止或超时，避免 UI 空轮询。
#[tauri::command]
#[specta::specta]
pub async fn terminal_read_chunk(
    state: State<'_, AppState>,
    shell_id: String,
    from_cursor: u64,
    wait_ms: Option<u64>,
) -> CommandResult<TerminalChunk> {
    match wait_ms {
        Some(wait_ms) if wait_ms > 0 => state
            .terminal
            .wait_chunk(&shell_id, from_cursor, wait_ms)
            .await
            .map_err(|e| term_err("wait_chunk", e)),
        _ => state
            .terminal
            .read_chunk(&shell_id, from_cursor)
            .await
            .map_err(|e| term_err("read_chunk", e)),
    }
}

/// 读取 agent oneshot 命令执行期间的实时输出（`live_id` = 工具调用 id）。
/// `wait_ms > 0` 时阻塞到有新输出、命令结束或超时。缓冲不存在时 `found=false`。
#[tauri::command]
#[specta::specta]
pub async fn terminal_live_output_read(
    live_id: String,
    from_cursor: u64,
    wait_ms: Option<u64>,
) -> CommandResult<LiveOutputChunk> {
    Ok(read_live(&live_id, from_cursor, wait_ms.unwrap_or(0)).await)
}

/// 同步前端终端可视尺寸到内核 PTY（行/列），保证 shell 换行正确。
#[tauri::command]
#[specta::specta]
pub async fn terminal_resize(
    state: State<'_, AppState>,
    shell_id: String,
    rows: u16,
    cols: u16,
) -> CommandResult<()> {
    state
        .terminal
        .resize(&shell_id, rows, cols)
        .await
        .map_err(|e| term_err("resize", e))
}

/// 向 session 写入原始输入（actor=User，可写 agent / user 会话）。
#[tauri::command]
#[specta::specta]
pub async fn terminal_write(
    state: State<'_, AppState>,
    shell_id: String,
    input: String,
) -> CommandResult<()> {
    state
        .terminal
        .write(&shell_id, &input, TerminalOwner::User)
        .await
        .map_err(|e| term_err("write", e))
}

/// 关闭 session 进程（actor=User）。日志文件保留，不随 kill 删除。
#[tauri::command]
#[specta::specta]
pub async fn terminal_kill(state: State<'_, AppState>, shell_id: String) -> CommandResult<()> {
    state
        .terminal
        .kill(&shell_id, TerminalOwner::User)
        .await
        .map_err(|e| term_err("kill", e))
}

/// 记录由 Shell Integration 确认执行完成的一条命令；写盘前统一脱敏与限长。
#[tauri::command]
#[specta::specta]
pub async fn terminal_history_record(
    state: State<'_, AppState>,
    shell_id: String,
    command: String,
    cwd: String,
    exit_code: Option<i32>,
) -> CommandResult<()> {
    const OP: &str = "terminal_history_record";
    tracing::debug!(cmd = OP, shell_id = %shell_id);
    history::record(
        &state.user_root(),
        RecordTerminalCommand {
            shell_id: &shell_id,
            command: &command,
            cwd: &cwd,
            exit_code,
        },
    )
    .map_err(|error| history_err(OP, error))
}

/// 查询当前用户的终端历史；可限定当前 Shell，并在脱敏后的命令文本上搜索。
#[tauri::command]
#[specta::specta]
pub async fn terminal_history_list(
    state: State<'_, AppState>,
    shell_id: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
) -> CommandResult<Vec<TerminalCommandHistoryRow>> {
    const OP: &str = "terminal_history_list";
    tracing::debug!(cmd = OP, shell_id = ?shell_id, limit = ?limit);
    history::list(
        &state.user_root(),
        shell_id.as_deref(),
        query.as_deref(),
        limit,
    )
    .map_err(|error| history_err(OP, error))
}

/// 清空当前用户的全部历史，或仅清理指定 Shell 的历史。
#[tauri::command]
#[specta::specta]
pub async fn terminal_history_clear(
    state: State<'_, AppState>,
    shell_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "terminal_history_clear";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    tracing::debug!(cmd = OP, shell_id = ?shell_id);
    history::clear(&state.user_root(), shell_id.as_deref()).map_err(|error| history_err(OP, error))
}
