//! session 共享状态：输出环形缓冲、状态机与日志写入。
//!
//! [`SessionShared`] 被 manager（读 / 等待）与后端任务（写入输出 / 终态）
//! 共同持有；两个后端（本地 PTY / SSH channel）经同一组入口更新状态，
//! manager 的 read / wait / list 不感知后端差异。

use super::command_marker;
use super::constants::OUTPUT_BUFFER_MAX_BYTES;
use super::logs::TerminalLogWriter;
use super::outcome::FinishedCommand;
use super::types::{TerminalKind, TerminalOwner, TerminalShellKind, TerminalStatus};
use std::collections::VecDeque;
use std::path::PathBuf;
use tokio::sync::{Mutex, Notify};
use tokio::time::Instant;

/// 记住的 agent 输入行数：wait 匹配 pattern 时据此剔除 shell 对命令的回显。
const ECHO_INPUTS_KEEP: usize = 16;

pub(super) struct SessionState {
    pub buffer: Vec<u8>,
    pub cursor: u64,
    pub status: TerminalStatus,
    pub exit_code: Option<i32>,
    /// agent 发给该会话的命令行（初始命令 + write），按发送顺序。
    pub echo_inputs: VecDeque<String>,
    /// 最近一个"命令结束"标记结束处的游标与它带的退出码（见 [`command_marker`]）。
    pub command_done_cursor: u64,
    pub command_exit_code: Option<i32>,
    /// 上面的退出码是 PowerShell 折叠出来的 1（拿不到真实码）。
    pub command_code_collapsed: bool,
    /// 上面的退出码是 Agent 的 cd 失败停下本行留下的 1。
    pub command_cd_stopped: bool,
    /// agent 最近一次发输入时的游标：之前的"命令结束"标记属于上一条命令。
    pub input_cursor: u64,
    /// Agent CMD 会话：最近一个提示符标记结束处的游标（见 `cmd_tracking`）。
    pub cmd_prompt_cursor: u64,
    /// Agent CMD 会话：当前命令还要再见几个提示符才算跑完（等不到结束标记时的兜底）。
    pub cmd_prompts_pending: usize,
    /// 最近一次创建 / 读 / 写 / 等待的时刻，空闲回收据此判定。前端 xterm 的增量轮询
    /// 与 resize 不算：标签开着就会一直轮询，算上就永远回收不了。
    pub last_activity: Instant,
}

impl SessionState {
    pub(super) fn new_running() -> Self {
        Self {
            buffer: Vec::new(),
            cursor: 0,
            status: TerminalStatus::Running,
            exit_code: None,
            echo_inputs: VecDeque::new(),
            command_done_cursor: 0,
            command_exit_code: None,
            command_code_collapsed: false,
            command_cd_stopped: false,
            input_cursor: 0,
            cmd_prompt_cursor: 0,
            cmd_prompts_pending: 0,
            last_activity: Instant::now(),
        }
    }

    pub(super) fn touch(&mut self) {
        self.last_activity = Instant::now();
    }

    /// 仍在运行、且最近一条命令已跑完回到提示符（之后没有新输入）。
    /// 只对会输出"命令结束"标记的 shell 有意义，调用方须先确认 `command_markers`。
    pub(super) fn idle_at_prompt(&self) -> bool {
        !self.status.is_terminal() && self.command_finished()
    }

    /// agent 最近一次输入之后命令已跑完（回到提示符）；退出码可能读不到（CMD 兜底）。
    pub(super) fn command_finished(&self) -> bool {
        self.command_done_cursor > self.input_cursor
    }

    /// agent 最近一次输入之后命令已跑完（回到提示符）时，返回它的退出码。
    /// 不看调用方的游标：结束标记即使已被上一次 execute / wait 读走，命令也确实不在跑了，
    /// 再等只会白白耗到超时。
    pub(super) fn finished_command_exit_code(&self) -> Option<i32> {
        if self.command_finished() {
            self.command_exit_code
        } else {
            None
        }
    }

    /// 跑完的命令连同它是不是折叠码、是不是 cd 停下的；码读不到时 `code` 为 None。
    pub(super) fn finished_command(&self) -> Option<FinishedCommand> {
        self.command_finished().then_some(FinishedCommand {
            code: self.command_exit_code,
            collapsed: self.command_code_collapsed,
            cd_stopped: self.command_cd_stopped,
        })
    }

    /// 记一次写入。用户在 xterm 里敲回车（或粘贴多行）可能起了新命令：之前的结束标记
    /// 不再代表"当前没有命令在跑"。用户的逐键输入不进回显表，回显剔除只针对 agent 的整行命令。
    pub(super) fn note_write(&mut self, input: &str, from_agent: bool) {
        self.touch();
        if from_agent {
            self.remember_inputs(input);
        } else if input.contains(['\r', '\n']) {
            self.input_cursor = self.cursor;
        }
    }

    pub(super) fn remember_inputs(&mut self, input: &str) {
        self.input_cursor = self.cursor;
        for line in input
            .split(['\r', '\n'])
            .map(str::trim)
            .filter(|l| !l.is_empty())
        {
            if self.echo_inputs.len() >= ECHO_INPUTS_KEEP {
                self.echo_inputs.pop_front();
            }
            self.echo_inputs.push_back(line.to_string());
        }
    }
}

pub(super) struct SessionShared {
    pub owner: TerminalOwner,
    pub kind: TerminalKind,
    pub shell: TerminalShellKind,
    pub command: String,
    /// 展示用工作目录：本地为规范化本地路径，SSH 为远端绝对路径。
    pub cwd: String,
    pub created_at_ms: i64,
    pub process_id: Option<u32>,
    pub log_path: PathBuf,
    pub state: Mutex<SessionState>,
    pub notify: Notify,
    pub log_writer: Option<TerminalLogWriter>,
    /// shell 会不会输出"命令结束"标记：本地 PowerShell / Bash 且用了内置集成脚本才会。
    pub command_markers: bool,
}

fn push_ring(st: &mut SessionState, bytes: &[u8]) {
    st.cursor = st.cursor.saturating_add(bytes.len() as u64);
    st.buffer.extend_from_slice(bytes);
    if st.buffer.len() > OUTPUT_BUFFER_MAX_BYTES {
        let overflow = st.buffer.len() - OUTPUT_BUFFER_MAX_BYTES;
        st.buffer.drain(0..overflow);
    }
    note_command_done(st, bytes.len());
    st.note_cmd_prompts(bytes.len());
}

/// 新输出连同前面可能被切开的半个标记一起扫，记下最后一个"命令结束"。
fn note_command_done(st: &mut SessionState, appended: usize) {
    let window_len = (appended + command_marker::MARKER_MAX_LEN).min(st.buffer.len());
    let window_start = st.buffer.len() - window_len;
    if let Some((end, done)) = command_marker::last_command_done(&st.buffer[window_start..]) {
        let done_cursor = st.cursor - (window_len - end) as u64;
        if done_cursor > st.command_done_cursor {
            st.command_done_cursor = done_cursor;
            st.command_exit_code = Some(done.code);
            st.command_code_collapsed = done.collapsed;
            st.command_cd_stopped = done.cd_stopped;
            // 终端不知道命令动了哪个仓库（git commit、改文件……），整体作废 git 状态缓存。
            crate::git_status::status_cache::invalidate_all();
        }
    }
}

/// 追加一段后端输出：推进游标、维护环形缓冲、写脱敏日志并唤醒 wait。
/// 本地 PTY 读取任务在阻塞线程内调用（`blocking_lock`）。
pub(super) fn append_output(shared: &SessionShared, bytes: &[u8]) {
    push_ring(&mut shared.state.blocking_lock(), bytes);
    if let Some(log_writer) = &shared.log_writer {
        log_writer.write(bytes);
    }
    shared.notify.notify_waiters();
}

/// [`append_output`] 的异步上下文版本（SSH channel 泵任务在 tokio task 内）。
pub(super) async fn append_output_async(shared: &SessionShared, bytes: &[u8]) {
    push_ring(&mut *shared.state.lock().await, bytes);
    if let Some(log_writer) = &shared.log_writer {
        log_writer.write(bytes);
    }
    shared.notify.notify_waiters();
}

fn apply_terminal_state(st: &mut SessionState, status: TerminalStatus, exit_code: Option<i32>) {
    // 只允许 Running → 终态一次；后到的终态不覆盖先到的。
    if !st.status.is_terminal() {
        st.status = status;
        st.exit_code = exit_code;
        crate::git_status::status_cache::invalidate_all();
    }
}

/// 把 session 置为终态、flush 日志并唤醒全部 wait（阻塞线程版本）。
pub(super) fn finish_session(
    shared: &SessionShared,
    status: TerminalStatus,
    exit_code: Option<i32>,
) {
    apply_terminal_state(&mut shared.state.blocking_lock(), status, exit_code);
    if let Some(log_writer) = &shared.log_writer {
        log_writer.flush();
    }
    shared.notify.notify_waiters();
}

/// [`finish_session`] 的异步上下文版本。
pub(super) async fn finish_session_async(
    shared: &SessionShared,
    status: TerminalStatus,
    exit_code: Option<i32>,
) {
    apply_terminal_state(&mut *shared.state.lock().await, status, exit_code);
    if let Some(log_writer) = shared.log_writer.clone() {
        let _ = tokio::task::spawn_blocking(move || log_writer.flush()).await;
    }
    shared.notify.notify_waiters();
}

#[cfg(test)]
mod tests {
    use super::*;

    const DONE_OK: &[u8] = b"out\r\n\x1b]633;D;stabledge;0\x07PS> ";

    #[test]
    fn finished_command_survives_a_consumed_marker_until_the_next_input() {
        let mut state = SessionState::new_running();
        state.note_write("cargo test\n", true);
        assert_eq!(state.finished_command_exit_code(), None);
        push_ring(&mut state, DONE_OK);
        // 结束标记早被上一次 wait 读走，调用方游标已在它之后，命令仍算已跑完。
        assert_eq!(state.finished_command_exit_code(), Some(0));
        state.note_write("npm run build\n", true);
        assert_eq!(state.finished_command_exit_code(), None);
    }

    #[test]
    fn user_enter_starts_a_new_command_but_keystrokes_do_not() {
        let mut state = SessionState::new_running();
        push_ring(&mut state, DONE_OK);
        state.note_write("l", false);
        state.note_write("s", false);
        assert_eq!(state.finished_command_exit_code(), Some(0));
        assert!(
            state.echo_inputs.is_empty(),
            "user keystrokes stay out of the echo list"
        );
        state.note_write("\r", false);
        assert_eq!(state.finished_command_exit_code(), None);
    }

    #[test]
    fn finished_command_carries_the_collapsed_flag() {
        let mut state = SessionState::new_running();
        state.note_write("Get-Item nope\n", true);
        push_ring(&mut state, b"\x1b]633;D;stabledge;1;collapsed\x07PS> ");
        let done = state.finished_command().expect("done");
        assert_eq!((done.code, done.collapsed), (Some(1), true));
        state.note_write("git status\n", true);
        push_ring(&mut state, b"\x1b]633;D;stabledge;128;exact\x07PS> ");
        let done = state.finished_command().expect("done");
        assert_eq!((done.code, done.collapsed), (Some(128), false));
        state.note_write("cd nope; npm i\n", true);
        push_ring(&mut state, b"\x1b]633;D;stabledge;1;cd_stopped\x07PS> ");
        let done = state.finished_command().expect("done");
        assert_eq!((done.code, done.cd_stopped), (Some(1), true));
    }
}
