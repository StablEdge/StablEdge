//! 本地 PTY 后端：portable-pty 起 shell 子进程，读取 / 监控任务写回
//! [`SessionShared`]，控制面实现 [`TerminalBackend`]。
//!
//! 两阶段构造：[`spawn`] 先开 PTY 并起子进程（此时才拿得到 PID，供 manager
//! 构造 `SessionShared`），[`LocalLaunch::attach`] 再挂读取 / 监控任务、写入
//! bootstrap 并交出后端控制柄。

use super::backend::TerminalBackend;
use super::bootstrap::build_shell_command;
use super::history::preload_for_owner;
use super::session::{append_output, finish_session, SessionShared};
use super::types::{TerminalOwner, TerminalShellKind, TerminalStatus};
use crate::process::process_tree::ProcessTree;
use crate::security::error::SecurityError;
use portable_pty::{native_pty_system, Child, ChildKiller, PtyPair, PtySize};
use std::io::Write as _;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

const READER_CHUNK_BYTES: usize = 8 * 1024;
/// CMD 的可选初始业务命令在 shell 就绪后再写入；终端初始化不走此通道。
const CMD_BOOTSTRAP_DELAY_MS: u64 = 400;
/// portable-pty 的 killer 在 Unix 上只发一次 SIGHUP、不升级；交互式 bash 还在跑
/// rcfile 时收到的 SIGHUP 会丢，shell 便一直活着（关掉的终端留下 bash 进程）。
/// 宽限期过后仍未被回收就补 SIGKILL。
#[cfg(unix)]
const KILL_ESCALATE_AFTER_MS: u64 = 500;
type SharedWriter = Arc<StdMutex<Option<Box<dyn std::io::Write + Send>>>>;

/// 关会话（kill / 空闲回收 / 删除对话 / 账号切换 / 宿主退出）时是否连同 shell 派生的
/// 进程一起结束。用户 11-06 01:00 拍板（Q280 做法二）：Agent 与用户终端都整树结束，
/// 从用户终端里打开的程序随标签页关闭。要按 owner 区分时只改这里。
pub(super) fn ends_process_tree_on_close(owner: TerminalOwner) -> bool {
    match owner {
        TerminalOwner::Agent | TerminalOwner::User => true,
    }
}

/// 已起进程、尚未挂任务的本地后端半成品。
pub(super) struct LocalLaunch {
    pair: PtyPair,
    reader: Box<dyn std::io::Read + Send>,
    writer: SharedWriter,
    child: Box<dyn Child + Send + Sync>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    tree: ProcessTree,
    pub process_id: Option<u32>,
}

/// 终端尺寸只按字符行列计量，像素尺寸不参与布局。
pub(super) fn pty_size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// 开 PTY 并起 shell 子进程（阶段一）。
// 8 个参数：PTY 初始尺寸（rows/cols）在 0.4.0 加入后越过 clippy 默认阈值 7。
// 这些参数分属安全边界（resource_dir / user_root / cwd）、shell 选择与终端尺寸
// 三组，包成结构体会多出一层只服务于本函数的类型，收益不抵可读性损失。
#[allow(clippy::too_many_arguments)]
pub(super) fn spawn(
    resource_dir: &Path,
    user_root: &Path,
    cwd: &Path,
    owner: TerminalOwner,
    shell: TerminalShellKind,
    configured_command_line: Option<&str>,
    size: PtySize,
) -> Result<LocalLaunch, SecurityError> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(size)
        .map_err(|e| SecurityError::Validation(format!("open pty failed: {e}")))?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| SecurityError::Validation(format!("clone pty reader failed: {e}")))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| SecurityError::Validation(format!("take pty writer failed: {e}")))?;
    let preload_history = preload_for_owner(user_root, owner);
    let mut command = build_shell_command(
        resource_dir,
        user_root,
        cwd,
        owner,
        shell,
        configured_command_line,
        &preload_history,
    )?;
    super::cmd_tracking::apply_env(&mut command, owner, shell);
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| SecurityError::Validation(format!("spawn terminal shell failed: {e}")))?;
    let killer = child.clone_killer();
    let process_id = child.process_id();
    use crate::process::host_job::KIND_TERMINAL;
    crate::process::host_job::adopt_pid(process_id, KIND_TERMINAL);
    let tree = if ends_process_tree_on_close(owner) {
        ProcessTree::adopt_pid(process_id, KIND_TERMINAL)
    } else {
        ProcessTree::disabled(KIND_TERMINAL)
    };
    Ok(LocalLaunch {
        pair,
        reader,
        writer: Arc::new(StdMutex::new(Some(writer))),
        child,
        killer,
        tree,
        process_id,
    })
}

impl LocalLaunch {
    /// 挂读取 / 监控任务、写入 bootstrap，交出后端控制柄（阶段二）。
    pub(super) fn attach(
        self,
        shared: Arc<SessionShared>,
        bootstrap: String,
        shell: TerminalShellKind,
    ) -> Box<dyn TerminalBackend> {
        spawn_reader(shared.clone(), self.reader, self.writer.clone());

        if !bootstrap.is_empty() {
            if shell == TerminalShellKind::Cmd && cfg!(target_os = "windows") {
                schedule_bootstrap_write(self.writer.clone(), bootstrap, CMD_BOOTSTRAP_DELAY_MS);
            } else if let Ok(mut guard) = self.writer.lock() {
                if let Some(w) = guard.as_mut() {
                    let _ = w.write_all(bootstrap.as_bytes());
                    let _ = w.flush();
                }
            }
        }

        let reaped = Arc::new(AtomicBool::new(false));
        spawn_monitor(shared, self.child, reaped.clone());

        Box::new(LocalPtyBackend {
            writer: self.writer,
            killer: StdMutex::new(self.killer),
            tree: self.tree,
            pty: StdMutex::new(self.pair),
            process_id: self.process_id,
            reaped,
        })
    }
}

/// 本地 PTY 后端控制柄。
struct LocalPtyBackend {
    writer: SharedWriter,
    killer: StdMutex<Box<dyn ChildKiller + Send + Sync>>,
    /// 会话专属进程树；只在 kill 时结束，shell 自行退出（用户敲 `exit`）不杀后台进程。
    tree: ProcessTree,
    /// 保活 PTY（master/slave），并供 `resize` 同步终端尺寸到内核。
    pty: StdMutex<PtyPair>,
    #[cfg_attr(not(unix), allow(dead_code))]
    process_id: Option<u32>,
    /// 监控任务 `wait` 返回（子进程已回收）后置位；未回收的 pid 不会被系统复用。
    #[cfg_attr(not(unix), allow(dead_code))]
    reaped: Arc<AtomicBool>,
}

impl TerminalBackend for LocalPtyBackend {
    fn write(&self, bytes: &[u8]) -> Result<(), SecurityError> {
        let mut guard = self
            .writer
            .lock()
            .map_err(|_| SecurityError::Validation("terminal writer lock poisoned".into()))?;
        let writer = guard
            .as_mut()
            .ok_or_else(|| SecurityError::Validation("terminal writer is closed".into()))?;
        writer
            .write_all(bytes)
            .map_err(|e| SecurityError::Validation(format!("write to terminal failed: {e}")))?;
        writer
            .flush()
            .map_err(|e| SecurityError::Validation(format!("flush terminal failed: {e}")))?;
        Ok(())
    }

    fn resize(&self, rows: u16, cols: u16) {
        if let Ok(guard) = self.pty.lock() {
            let _ = guard.master.resize(pty_size(rows, cols));
        }
    }

    fn kill(&self) {
        // 先给 shell 发原有的结束信号（Unix 为 SIGHUP，交互 shell 会转发给各作业的进程组），
        // 再结束整棵树；收编失败时后者是空操作，即旧行为。
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
        #[cfg(unix)]
        if let Some(pid) = self.process_id {
            let reaped = self.reaped.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(KILL_ESCALATE_AFTER_MS));
                if !reaped.load(Ordering::SeqCst) {
                    // SAFETY: 只发信号，不涉及内存；pid 尚未被 wait 回收，仍属于该子进程。
                    unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
                }
            });
        }
        self.tree.terminate();
    }
}

fn spawn_reader<R>(shared: Arc<SessionShared>, mut reader: R, writer: SharedWriter)
where
    R: std::io::Read + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let mut buf = vec![0u8; READER_CHUNK_BYTES];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    respond_to_terminal_queries(&buf[..n], &writer);
                    append_output(&shared, &buf[..n]);
                }
            }
        }
    });
}

fn respond_to_terminal_queries(bytes: &[u8], writer: &SharedWriter) {
    if !bytes.windows(4).any(|w| w == b"\x1b[6n") {
        return;
    }
    if let Ok(mut guard) = writer.lock() {
        if let Some(w) = guard.as_mut() {
            // Device Status Report: minimal cursor position response (row 1, col 1).
            let _ = w.write_all(b"\x1b[1;1R");
            let _ = w.flush();
        }
    }
}

fn spawn_monitor(
    shared: Arc<SessionShared>,
    mut child: Box<dyn Child + Send + Sync>,
    reaped: Arc<AtomicBool>,
) {
    tokio::task::spawn_blocking(move || {
        let (status, code) = match child.wait() {
            Ok(s) => (TerminalStatus::Exited, Some(s.exit_code() as i32)),
            Err(_) => (TerminalStatus::Failed, None),
        };
        reaped.store(true, Ordering::SeqCst);
        finish_session(&shared, status, code);
    });
}

#[cfg(all(test, target_os = "windows"))]
#[path = "process_tree_session_tests.rs"]
mod process_tree_session_tests;

fn schedule_bootstrap_write(writer_handle: SharedWriter, payload: String, delay_ms: u64) {
    tokio::task::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(delay_ms));
        if let Ok(mut guard) = writer_handle.lock() {
            if let Some(w) = guard.as_mut() {
                let _ = w.write_all(payload.as_bytes());
                let _ = w.flush();
            }
        }
    });
}
