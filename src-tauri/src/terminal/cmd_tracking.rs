//! Agent 自己开的 CMD 常驻会话取真实退出码（Q-44 B）。
//!
//! CMD 没有集成脚本可注入，只能在 Agent 写进去的每条命令行前后各接一段：
//! - 前缀 `%__SE_B%` 展开成 `set "__SE_RC=-"& (call )& `：先把 ERRORLEVEL 清 0，这一行没动它
//!   （echo、set……）时结束标记就不会带上上一行的码；本行里的 `%errorlevel%` 是解析时展开的，仍看到
//!   上一行的码。`__SE_RC` 先置成 `-`：后缀里记码那步被 Ctrl+C 打掉时，标记带的是解析不了的 `-`
//!   （丢弃，走提示符兜底），而不是上一条命令的旧码。
//! - 后缀 `%__SE_D%` 展开成 `& call set __SE_RC=%ERRORLEVEL%& call echo <D 标记>& call
//!   "%ComSpec%" /d /c exit %__SE_RC%`：`call` 让 `%ERRORLEVEL%` 在命令跑完后才二次展开，取到的
//!   是真实码；末尾再把 ERRORLEVEL 设回这个码，下一行解析时的 `%errorlevel%` 不受影响。
//!
//! 两段都放在会话启动时注入的环境变量里：ConPTY 输入里敲不进 ESC（会清空命令行），环境变量
//! 可以带控制字符，命令行里只出现 `%名字%`。另把 PROMPT 设成带提示符标记的样子，结束标记
//! 出不来时（`rem`、条件为假的 `if`、`for`、引号没配对、续行……）靠「回到提示符」兜底判命令
//! 跑完，码报 unavailable，绝不猜 0。用户自己开的 CMD 一概不动。
//!
//! 代价：Agent 之后的下一行用 `if errorlevel N`（运行时判定）看到的是 0，要用 `%errorlevel%`
//! 或看 shell_end；卡片里的实时回显会带着 `%__SE_B%` / `%__SE_D%` 两个记号（Q-78 方案 C 改短）。
//! 旧长记号 `%__SE_BEGIN%` / `%__SE_DONE%` 仍会被 `strip_tokens` 剥掉，用来兼容含旧记号的日志和输出。

use super::bootstrap::bootstrap_terminal_start;
use super::session::{SessionShared, SessionState};
use super::types::{TerminalKind, TerminalOwner, TerminalShellKind};
use super::CreateParams;
use portable_pty::CommandBuilder;
use std::path::Path;

const ENV_BEGIN: &str = "__SE_B";
const ENV_DONE: &str = "__SE_D";
const BEGIN_VALUE: &str = "set \"__SE_RC=-\"& (call )& ";
const DONE_VALUE: &str = "& call set __SE_RC=%ERRORLEVEL%& call echo \x1b]633;D;stabledge;%__SE_RC%;exact\x07& call \"%ComSpec%\" /d /c exit %__SE_RC%";
const PROMPT_VALUE: &str = "$E]633;A;stabledge$E\\$P$G";
/// 命令行里引用两段的记号；agent 读到的文本里会剔掉它们。
pub(super) const BEGIN_TOKEN: &str = "%__SE_B%";
pub(super) const DONE_TOKEN: &str = "%__SE_D%";
/// 0.4.5 之前的长记号：只在 `strip_tokens` 里剥掉，不再写进命令行。
pub(super) const LEGACY_BEGIN_TOKEN: &str = "%__SE_BEGIN%";
pub(super) const LEGACY_DONE_TOKEN: &str = "%__SE_DONE%";
/// PROMPT 每次显示提示符时输出的标记（ST 结尾，与 D 标记的 BEL 结尾区分开）。
const PROMPT_MARKER: &[u8] = b"\x1b]633;A;stabledge\x1b\\";

/// 只有 Agent 自己开的本地 CMD 会话接前后缀（Windows）。
pub(super) fn tracks(owner: TerminalOwner, shell: TerminalShellKind) -> bool {
    owner == TerminalOwner::Agent && shell == TerminalShellKind::Cmd && cfg!(target_os = "windows")
}

fn tracks_session(shared: &SessionShared) -> bool {
    shared.kind == TerminalKind::Local && tracks(shared.owner, shared.shell)
}

/// 记一次写入（见 `SessionState::note_write`）并给出真正要发的文本：Agent CMD 会话里 agent 的命令加前后缀。
pub(super) async fn note_write(shared: &SessionShared, input: &str, from_agent: bool) -> String {
    let tracked = tracks_session(shared);
    let mut state = shared.state.lock().await;
    let sent = if from_agent && tracked {
        state.prepare_cmd_input(input)
    } else {
        // 用户在 Agent 的 CMD 会话里自己敲回车：没有结束标记，靠下一个提示符判跑完。
        if tracked && input.contains(['\r', '\n']) && state.cmd_at_prompt() {
            state.cmd_prompts_pending = 1 + state.cmd_stale_prompts();
        }
        input.to_string()
    };
    state.note_write(input, from_agent);
    sent
}

/// 本地会话的启动载荷（`bootstrap_terminal_start`），初始命令经 `initial_command` 处理。
pub(super) async fn bootstrap(shared: &SessionShared, cwd: &Path, params: &CreateParams) -> String {
    let command = initial_command(shared, &params.command).await;
    bootstrap_terminal_start(cwd, &command, params.shell, params.owner)
}

/// 创建时带的初始命令：Agent CMD 会话同样加前后缀（提交键由 bootstrap 补）。
async fn initial_command(shared: &SessionShared, command: &str) -> String {
    if command.trim().is_empty() || !tracks_session(shared) {
        return command.to_string();
    }
    let wrapped = shared
        .state
        .lock()
        .await
        .prepare_cmd_input(&format!("{command}\n"));
    let body = wrapped.strip_suffix('\n').unwrap_or(&wrapped);
    body.replace('\n', "\r")
}

/// 会话启动时注入前后缀与带标记的 PROMPT（只给 Agent 的本地 CMD）。
pub(super) fn apply_env(cmd: &mut CommandBuilder, owner: TerminalOwner, shell: TerminalShellKind) {
    if !tracks(owner, shell) {
        return;
    }
    cmd.env(ENV_BEGIN, BEGIN_VALUE);
    cmd.env(ENV_DONE, DONE_VALUE);
    cmd.env("PROMPT", PROMPT_VALUE);
}

/// 给 agent 读的文本里去掉前后缀记号（命令回显里会出现它们）。
pub(super) fn strip_tokens(text: &str) -> String {
    if !text.contains("%__SE_") {
        return text.to_string();
    }
    text.replace(LEGACY_BEGIN_TOKEN, "")
        .replace(LEGACY_DONE_TOKEN, "")
        .replace(BEGIN_TOKEN, "")
        .replace(DONE_TOKEN, "")
}

/// 一段输入加完前后缀的结果：`prompts` 是其中在提示符下提交的行数（每行跑完回一次提示符）。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Wrapped {
    pub text: String,
    pub prompts: usize,
}

/// 一行的形状：引号外括号的净增减、引号是否配对、是否以续行符 `^` 结尾。
struct Shape {
    paren_delta: i32,
    odd_quotes: bool,
    caret_end: bool,
}

fn shape(line: &str) -> Shape {
    let (mut paren_delta, mut in_quote, mut caret_end) = (0, false, false);
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        caret_end = false;
        match c {
            '"' => in_quote = !in_quote,
            '^' if !in_quote => caret_end = chars.next().is_none(),
            '(' if !in_quote => paren_delta += 1,
            ')' if !in_quote => paren_delta -= 1,
            _ => {}
        }
    }
    Shape {
        paren_delta,
        odd_quotes: in_quote,
        caret_end,
    }
}

/// 以 `for` 开头的行：循环体每轮都会跑后缀，第一轮就会冒出结束标记。
fn starts_with_for(line: &str) -> bool {
    let head = line
        .trim_start()
        .trim_start_matches('@')
        .to_ascii_lowercase();
    head.strip_prefix("for")
        .is_some_and(|rest| rest.starts_with([' ', '\t', '/']))
}

/// 这一行接上后缀后语法会变或者后缀根本跑不到，就不接（交给提示符兜底）。
fn done_suffix_allowed(line: &str, shape: &Shape, starts_command: bool) -> bool {
    let breaks = shape.odd_quotes
        || line.trim_end().ends_with(['&', '|', '<', '>', '('])
        || (starts_command && starts_with_for(line))
        || line.contains(DONE_TOKEN);
    !breaks
}

/// 逐行加前后缀。只处理已提交（后面跟着换行）的行；结尾没换行的残段原样留着。
/// 前缀加在每条顶层命令前（续行、括号块里的行不加）；后缀只接在最后一条非空命令行末尾，
/// 且该行要结束全部括号块、不以 `^` 续行。
pub(super) fn wrap_commands(input: &str) -> Wrapped {
    let unified = input.replace("\r\n", "\n").replace('\r', "\n");
    let mut segments: Vec<&str> = unified.split('\n').collect();
    let rest = segments.pop().unwrap_or_default();
    let last_nonempty = segments.iter().rposition(|line| !line.trim().is_empty());
    let (mut depth, mut continued, mut prompts) = (0_i32, false, 0_usize);
    let mut out = String::with_capacity(unified.len() + 32);
    for (index, line) in segments.iter().enumerate() {
        let starts_command = depth == 0 && !continued;
        let line_shape = shape(line);
        depth = (depth + line_shape.paren_delta).max(0);
        continued = line_shape.caret_end;
        if starts_command {
            prompts += 1;
        }
        let trimmed = line.trim_start();
        let wrap = !trimmed.is_empty() && !trimmed.starts_with(':');
        if wrap && starts_command && !line.contains(BEGIN_TOKEN) {
            out.push_str(BEGIN_TOKEN);
        }
        out.push_str(line);
        let closes = depth == 0 && !continued;
        if wrap
            && closes
            && Some(index) == last_nonempty
            && done_suffix_allowed(line, &line_shape, starts_command)
        {
            out.push_str(DONE_TOKEN);
        }
        out.push('\n');
    }
    out.push_str(rest);
    Wrapped { text: out, prompts }
}

impl SessionState {
    /// 还没显示、但会排在这次写入前面的提示符个数：启动后的第一个，或上一条命令已带回结束标记、
    /// 它的提示符还在路上。
    fn cmd_stale_prompts(&self) -> usize {
        let startup = self.cmd_prompt_cursor == 0;
        let after_marker =
            self.command_exit_code.is_some() && self.command_done_cursor > self.cmd_prompt_cursor;
        usize::from(startup || after_marker)
    }

    /// 现在写进来的是提示符下的新命令，而不是给正在跑的程序的输入（如 `set /p` 的回答）。
    fn cmd_at_prompt(&self) -> bool {
        self.cmd_prompts_pending == 0
            || self.command_finished()
            || self.cmd_prompt_cursor > self.input_cursor
    }

    /// Agent CMD 会话的一次写入：在提示符下就加前后缀并记下要等几个提示符；命令还在跑时原样发。
    /// 须在 `note_write` 之前调（它会推进 `input_cursor`）。
    pub(super) fn prepare_cmd_input(&mut self, input: &str) -> String {
        if !self.cmd_at_prompt() {
            return input.to_string();
        }
        let wrapped = wrap_commands(input);
        if wrapped.prompts > 0 {
            self.cmd_prompts_pending = wrapped.prompts + self.cmd_stale_prompts();
        }
        wrapped.text
    }

    /// 新输出里的提示符标记：命令没带回结束标记、而该回的提示符都回来了，就判跑完、码读不到。
    pub(super) fn note_cmd_prompts(&mut self, appended: usize) {
        let window_len = (appended + PROMPT_MARKER.len() - 1).min(self.buffer.len());
        let window_start = self.buffer.len() - window_len;
        let base = self.cursor - window_len as u64;
        let window = &self.buffer[window_start..];
        let ends: Vec<u64> = window
            .windows(PROMPT_MARKER.len())
            .enumerate()
            .filter(|(_, bytes)| *bytes == PROMPT_MARKER)
            .map(|(at, _)| base + (at + PROMPT_MARKER.len()) as u64)
            .filter(|end| *end > self.cmd_prompt_cursor)
            .collect();
        for end in ends {
            self.cmd_prompt_cursor = end;
            if self.command_finished() {
                self.cmd_prompts_pending = 0;
                continue;
            }
            if self.cmd_prompts_pending == 0 {
                continue;
            }
            self.cmd_prompts_pending -= 1;
            if self.cmd_prompts_pending == 0 {
                self.command_done_cursor = end;
                self.command_exit_code = None;
                self.command_code_collapsed = false;
                self.command_cd_stopped = false;
            }
        }
    }
}

#[cfg(test)]
#[path = "cmd_tracking_tests.rs"]
mod tests;
