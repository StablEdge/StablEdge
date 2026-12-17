//! `TerminalSessionManager`：常驻 terminal session 注册表与后端编排。
//!
//! 后端差异被收敛到 [`super::backend::TerminalBackend`]（本地 PTY /
//! SSH channel），输出与终态由各后端任务直接写 [`SessionShared`]；本文件只
//! 负责注册表生命周期（create / prune / list）与读侧语义（read / read_chunk
//! / wait），以及经后端控制柄转发的 write / resize / kill。

mod agent_write;
mod oneshot_log;
mod reading;
mod reclaim;

use super::agent_grants::AgentWriteGrants;
use super::backend::TerminalBackend;
use super::bootstrap::{bootstrap_ssh_start, normalize_agent_input};
use super::chunk::{evaluate_wait, snapshot, wait as wait_chunk_output};
use super::command_marker::emits_markers_for;
use super::constants::{
    COMMAND_PREVIEW_MAX_CHARS, MAX_LIVE_SESSIONS, READ_TAIL_MAX_BYTES,
    TERMINAL_INITIAL_COLS_DEFAULT, TERMINAL_INITIAL_ROWS_DEFAULT, WAIT_MAX_TIMEOUT_SECS,
    WAIT_NOTIFY_SLICE_MS,
};
use super::cwd::ensure_cwd_for_spawn;
use super::logs::{build_log_path, cleanup_log_dir, open_log_writer, session_log_header};
use super::output::{tail_bytes, terminal_text_for_agent, truncate_chars};
use super::session::{finish_session_async, SessionShared, SessionState};
use super::types::{
    TerminalChunk, TerminalKind, TerminalOwner, TerminalReadResult, TerminalSessionInfo,
    TerminalShellKind, TerminalStatus, TerminalWaitResult, TerminalWaitUntil,
};
use super::{backend_local, backend_ssh, cmd_tracking};
use crate::security::error::SecurityError;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, Notify};
use tokio::time::Instant;

/// SSH session 的目标描述（`kind == Ssh` 时必填）。
pub struct RemoteTerminalTarget {
    pub profile_id: String,
    /// 远端工作目录（绝对路径，经 bootstrap `cd` 注入）。
    pub cwd: String,
}

/// 创建 session 的入参。
pub struct CreateParams {
    pub owner: TerminalOwner,
    pub kind: TerminalKind,
    pub shell: TerminalShellKind,
    pub shell_command_line: Option<String>,
    pub command: String,
    /// 本地工作目录：Local 后端的 spawn cwd；Ssh 后端用作日志锚点目录
    /// （远端无本地盘，session 日志仍落调用方给出的本地目录下）。
    pub cwd: PathBuf,
    pub remote: Option<RemoteTerminalTarget>,
}

struct SessionEntry {
    scope: AccountScopeSnapshot,
    /// Agent 常驻会话只归创建它的 thread；用户终端为 None，另走 focus grant。
    agent_thread_id: Option<String>,
    shared: Arc<SessionShared>,
    backend: Box<dyn TerminalBackend>,
}

/// 常驻 terminal session 注册表 + 后端编排。
pub struct TerminalSessionManager {
    sessions: Mutex<HashMap<String, SessionEntry>>,
    seq: AtomicU64,
    resource_dir: PathBuf,
    /// 动态账号作用域：每次操作取快照，禁止跨账号复用 session。
    account_scope: Arc<AccountScope>,
    /// SSH 后端的连接来源。`initialize` 阶段注入；未注入时 Ssh 创建报错
    /// （单测 / 本地-only 场景不受影响）。
    remote: OnceLock<Arc<crate::remote::ConnectionManager>>,
    /// 专注模式下交给某条对话 agent 写入的用户终端。
    agent_grants: AgentWriteGrants,
    /// 空闲回收后台任务是否已启动（每个 manager 只启一次）。
    idle_sweeper_started: AtomicBool,
}

impl TerminalSessionManager {
    pub fn new(resource_dir: PathBuf, account_scope: Arc<AccountScope>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            resource_dir,
            account_scope,
            remote: OnceLock::new(),
            agent_grants: AgentWriteGrants::default(),
            idle_sweeper_started: AtomicBool::new(false),
        }
    }

    /// setup 阶段注入 SSH 连接管理器。重复调用无效果。
    pub fn attach_remote(&self, remote: Arc<crate::remote::ConnectionManager>) {
        let _ = self.remote.set(remote);
    }

    /// 创建一个使用兼容默认网格的常驻 session（Agent/旧调用方）。
    pub async fn create(&self, params: CreateParams) -> Result<TerminalSessionInfo, SecurityError> {
        self.create_sized(
            params,
            TERMINAL_INITIAL_ROWS_DEFAULT,
            TERMINAL_INITIAL_COLS_DEFAULT,
        )
        .await
    }

    /// 使用前端实测网格创建 session，避免 shell 首帧后再大幅 resize 产生空白历史。
    pub async fn create_sized(
        &self,
        params: CreateParams,
        rows: u16,
        cols: u16,
    ) -> Result<TerminalSessionInfo, SecurityError> {
        self.create_with(params, rows, cols, None).await
    }

    /// Agent 常驻会话：日志落到对话所属项目根的 terminal_log，而不是命令 cwd（可能是
    /// 子目录或临时工作树）——同项目的其它窗口 / 对话按固定位置就能找到。
    pub async fn create_logged_at(
        &self,
        params: CreateParams,
        log_root: &Path,
    ) -> Result<TerminalSessionInfo, SecurityError> {
        self.create_with(
            params,
            TERMINAL_INITIAL_ROWS_DEFAULT,
            TERMINAL_INITIAL_COLS_DEFAULT,
            Some(log_root),
        )
        .await
    }

    async fn create_with(
        &self,
        params: CreateParams,
        rows: u16,
        cols: u16,
        log_root: Option<&Path>,
    ) -> Result<TerminalSessionInfo, SecurityError> {
        let scope = self.account_scope.snapshot();
        let created_at_ms = now_ms();
        let seq = self.seq.fetch_add(1, Ordering::SeqCst);
        let shell_id = format!("term-{}-{}", created_at_ms, seq);
        let local_cwd = ensure_cwd_for_spawn(&params.cwd);
        let log_path = build_log_path(log_root.unwrap_or(&local_cwd), &shell_id);

        // 限额预检 + 机会式日志保留清理（在打开新日志前扫描同目录，按保留
        // 策略删除过期/超额的历史日志，跳过仍活跃 session 的日志）。
        // 满额时先腾掉最久未用的空闲 Agent 终端，腾不出位才拒绝。
        let (evicted, full) = {
            let mut sessions = self.sessions.lock().await;
            self.remove_other_scopes(&mut sessions, &scope);
            self.prune_finished(&mut sessions).await;
            let evicted = self.evict_idle_for_slot(&mut sessions);
            let full = sessions.len() >= MAX_LIVE_SESSIONS;
            if let Some(dir) = log_path.parent().filter(|_| !full) {
                cleanup_log_dir(dir, &active_log_names_in(&sessions, dir));
            }
            (evicted, full)
        };
        reclaim::finish_reclaimed(evicted).await;
        if full {
            return Err(session_limit_error());
        }
        // SSH 建连可能耗时数秒（含退避重试），不持注册表锁跨越后端启动。
        let log_writer = open_log_writer(&log_path);
        if let Some(writer) = &log_writer {
            let shown_cwd = match &params.remote {
                Some(target) => target.cwd.clone(),
                None => local_cwd.to_string_lossy().to_string(),
            };
            writer.write(
                session_log_header(params.owner, params.kind, params.shell, &shown_cwd).as_bytes(),
            );
        }
        let (shared, backend) = match params.kind {
            TerminalKind::Local => {
                let launch = backend_local::spawn(
                    &self.resource_dir,
                    &scope.user_root,
                    &local_cwd,
                    params.owner,
                    params.shell,
                    params.shell_command_line.as_deref(),
                    backend_local::pty_size(rows, cols),
                )?;
                let shared = Arc::new(SessionShared {
                    owner: params.owner,
                    kind: params.kind,
                    shell: params.shell,
                    command: truncate_chars(&params.command, COMMAND_PREVIEW_MAX_CHARS),
                    cwd: local_cwd.to_string_lossy().to_string(),
                    created_at_ms,
                    process_id: launch.process_id,
                    log_path: log_path.clone(),
                    state: Mutex::new(SessionState::new_running()),
                    notify: Notify::new(),
                    log_writer: log_writer.clone(),
                    command_markers: emits_markers_for(&params),
                });
                let bootstrap = cmd_tracking::bootstrap(&shared, &local_cwd, &params).await;
                let backend = launch.attach(shared.clone(), bootstrap, params.shell);
                (shared, backend)
            }
            TerminalKind::Ssh => {
                let target = params.remote.ok_or_else(|| {
                    SecurityError::Validation(
                        "ssh terminal requires a remote target (profile_id + cwd)".into(),
                    )
                })?;
                let remote_mgr = self
                    .remote
                    .get()
                    .ok_or_else(|| {
                        SecurityError::Validation("ssh terminal backend is not initialized".into())
                    })?
                    .clone();
                let launch =
                    backend_ssh::spawn(&remote_mgr, &target.profile_id, rows, cols).await?;
                let shared = Arc::new(SessionShared {
                    owner: params.owner,
                    kind: params.kind,
                    shell: params.shell,
                    command: truncate_chars(&params.command, COMMAND_PREVIEW_MAX_CHARS),
                    cwd: target.cwd.clone(),
                    created_at_ms,
                    process_id: None,
                    log_path: log_path.clone(),
                    state: Mutex::new(SessionState::new_running()),
                    notify: Notify::new(),
                    log_writer,
                    command_markers: false,
                });
                let bootstrap = bootstrap_ssh_start(&target.cwd, &params.command);
                let backend = launch.attach(shared.clone(), bootstrap);
                (shared, backend)
            }
        };
        if params.owner == TerminalOwner::Agent {
            shared.state.lock().await.remember_inputs(&params.command);
        }

        let info = reading::snapshot_info(&shell_id, &shared, None).await;
        let mut sessions = self.sessions.lock().await;
        if self.account_scope.snapshot() != scope {
            backend.kill();
            return Err(scope_changed());
        }
        self.remove_other_scopes(&mut sessions, &scope);
        let evicted = self.evict_idle_for_slot(&mut sessions);
        if sessions.len() >= MAX_LIVE_SESSIONS {
            // 建连窗口内并发把额度占满：回收刚起的后端，维持硬上限。
            backend.kill();
            return Err(session_limit_error());
        }
        sessions.insert(
            shell_id,
            SessionEntry {
                scope,
                agent_thread_id: None,
                shared,
                backend,
            },
        );
        drop(sessions);
        reclaim::finish_reclaimed(evicted).await;
        Ok(info)
    }

    /// 将刚创建的 Agent 常驻会话绑定到权威 thread。路由必须在把 shell_id
    /// 返回给 Sidecar 前完成绑定。
    pub async fn bind_agent_thread(
        &self,
        shell_id: &str,
        thread_id: &str,
    ) -> Result<(), SecurityError> {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() {
            return Err(SecurityError::Validation(
                "thread_id is required for persistent agent terminal".into(),
            ));
        }
        let scope = self.account_scope.snapshot();
        let mut sessions = self.sessions.lock().await;
        let entry = sessions
            .get_mut(shell_id)
            .ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        if entry.shared.owner != TerminalOwner::Agent {
            return Err(SecurityError::Validation(
                "cannot bind a user-created terminal to an agent thread".into(),
            ));
        }
        entry.agent_thread_id = Some(thread_id.to_string());
        Ok(())
    }

    /// Security Gateway 的 Agent 路由在每次按 shell_id 操作前调用。用户终端仍由
    /// focus grant 控制；Agent 自建终端必须属于当前请求 thread。
    pub async fn ensure_agent_thread_access(
        &self,
        shell_id: &str,
        thread_id: Option<&str>,
    ) -> Result<(), SecurityError> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        if entry.shared.owner == TerminalOwner::User {
            return Ok(());
        }
        let supplied = thread_id.unwrap_or_default().trim();
        if supplied.is_empty() || entry.agent_thread_id.as_deref() != Some(supplied) {
            return Err(SecurityError::Unauthorized(
                "terminal session belongs to another conversation".into(),
            ));
        }
        Ok(())
    }

    /// 把前端终端可视尺寸同步到后端（内核 PTY / SSH window-change）。
    pub async fn resize(&self, shell_id: &str, rows: u16, cols: u16) -> Result<(), SecurityError> {
        if rows == 0 || cols == 0 {
            return Ok(());
        }
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        entry.backend.resize(rows, cols);
        Ok(())
    }

    /// 向 session 写入输入。`actor` 用于权限边界（agent 不能写 user 会话）。
    pub async fn write(
        &self,
        shell_id: &str,
        input: &str,
        actor: TerminalOwner,
    ) -> Result<(), SecurityError> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        ensure_can_mutate(entry.shared.owner, actor)?;
        let from_agent = actor == TerminalOwner::Agent;
        let input = &cmd_tracking::note_write(&entry.shared, input, from_agent).await;
        if !from_agent {
            return entry.backend.write(input.as_bytes());
        }
        let input = match entry.shared.kind {
            TerminalKind::Local => normalize_agent_input(input, entry.shared.shell),
            TerminalKind::Ssh => input.to_string(),
        };
        entry.backend.write(input.as_bytes())
    }

    /// 结束 session 后端。日志文件**不**随 kill 删除（用于失败诊断）。
    pub async fn kill(&self, shell_id: &str, actor: TerminalOwner) -> Result<(), SecurityError> {
        let scope = self.account_scope.snapshot();
        let sessions = self.sessions.lock().await;
        let entry = sessions.get(shell_id).ok_or_else(|| not_found(shell_id))?;
        ensure_current_scope(entry, &scope, shell_id)?;
        ensure_can_mutate(entry.shared.owner, actor)?;
        entry.backend.kill();
        // kill 是向后端发信号，不保证退出观察任务已来得及回写状态。这里同步标记 Killed，
        // 让紧接着的 list/read 不会再次暴露一个陈旧的 running session。
        finish_session_async(&entry.shared, TerminalStatus::Killed, None).await;
        Ok(())
    }

    /// 账号作用域切换前终止并清空全部本地/SSH 终端。
    pub async fn kill_all(&self) {
        let mut sessions = self.sessions.lock().await;
        for (_, entry) in sessions.drain() {
            entry.backend.kill();
        }
        self.agent_grants.clear();
    }

    /// 从注册表移除已结束的 session 条目（不删日志）。
    async fn prune_finished(&self, sessions: &mut HashMap<String, SessionEntry>) {
        let mut finished = Vec::new();
        for (id, entry) in sessions.iter() {
            if entry.shared.state.lock().await.status.is_terminal() {
                finished.push(id.clone());
            }
        }
        for id in finished {
            sessions.remove(&id);
            self.agent_grants.revoke_shell(&id);
        }
    }

    fn remove_other_scopes(
        &self,
        sessions: &mut HashMap<String, SessionEntry>,
        current: &AccountScopeSnapshot,
    ) {
        sessions.retain(|_, entry| {
            let keep = entry.scope == *current;
            if !keep {
                entry.backend.kill();
            }
            keep
        });
    }
}

fn ensure_can_mutate(owner: TerminalOwner, actor: TerminalOwner) -> Result<(), SecurityError> {
    if actor == TerminalOwner::Agent && owner == TerminalOwner::User {
        return Err(SecurityError::Validation(
            "permission denied: agent cannot control a user-created terminal".into(),
        ));
    }
    Ok(())
}

/// 收集某日志目录下仍活跃（注册表中存在）session 的日志文件名，清理时跳过。
fn active_log_names_in(
    sessions: &HashMap<String, SessionEntry>,
    dir: &std::path::Path,
) -> HashSet<OsString> {
    let mut set = HashSet::new();
    for entry in sessions.values() {
        let lp = &entry.shared.log_path;
        if lp.parent() == Some(dir) {
            if let Some(name) = lp.file_name() {
                set.insert(name.to_os_string());
            }
        }
    }
    set
}

fn session_limit_error() -> SecurityError {
    SecurityError::Validation(format!(
        "terminal session limit reached ({MAX_LIVE_SESSIONS})"
    ))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn not_found(shell_id: &str) -> SecurityError {
    SecurityError::Validation(format!("terminal session not found: {shell_id}"))
}

fn scope_changed() -> SecurityError {
    SecurityError::Validation("account scope changed while creating terminal session".into())
}

fn ensure_current_scope(
    entry: &SessionEntry,
    current: &AccountScopeSnapshot,
    shell_id: &str,
) -> Result<(), SecurityError> {
    if entry.scope != *current {
        return Err(not_found(shell_id));
    }
    Ok(())
}
