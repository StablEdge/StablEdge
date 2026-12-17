//! oneshot 退出码的补充说明：退出码本身不改，只补上「它可能不代表命令坏了 / 好了」的说明。
//!
//! - `hint=no_match` / `has_diff`：搜索类、差异检查类命令约定用 1 表示「没搜到」「有差异」，
//!   错误另用 ≥2。只在退出码恰为 1、且这条命令是整行**最后一段**（决定退出码的那段）时标注。
//! - `hint=cmd_chain`：CMD 的 `a & b` 只返回最后一段的码，前面几段失败看不出来。
//! - `code_source=collapsed`：PowerShell oneshot 的收尾脚本（`ps_exit.rs`）在拿不到原生程序码时
//!   记 1，此时 1 只表示「最后一条语句失败」。原生程序真返回 1 时也是 1，区分不了，因此只降为
//!   「不一定是真实码」的说明。
//! - `suspected_failure`：退出码 0，但 **stderr** 里有强失败迹象（见 [`SUSPECTED_MARKERS`]）。
//!   只看 stderr、只认行首锚定的强标记：stdout 常是文件内容 / 搜索结果，里面出现 `error:` 不说明
//!   命令失败；搜索 / 差异类命令不判。门槛见 [`SUSPECTED_FAILURE_MIN_MARKER_LINES`]。
//!   PowerShell 另认错误记录行 [`POWERSHELL_ERROR_RECORD_MARKER`]：`a; b` 中 `a` 的非终止错误
//!   不影响退出码（最后一条说了算），只能从这里看出来；原生程序 stderr 被包成的
//!   [`POWERSHELL_NATIVE_STDERR_ERROR_ID`] 不算。
//! - `hint=bare_exit` / `native_masked`：PowerShell 退出码 0，但状态旁路文件说明此前有原生命令返回了
//!   非零码（见 [`powershell_status`]）。
//! - `hint=cd_failed`：PowerShell 退出码 1 是 Agent 的 cd 失败停下了本行（后续命令未执行），码是真实的。

use super::{CodeSource, ShellEndHint, ShellOutcome};
use crate::terminal::constants::{
    POWERSHELL_ERROR_RECORD_MARKER, POWERSHELL_NATIVE_STDERR_ERROR_ID,
};
use crate::terminal::TerminalShellKind;

/// 搜索 / 差异检查类命令约定的「没搜到 / 有差异」退出码。
const CONVENTIONAL_FALSE_CODE: i32 = 1;
/// 至少这么多行 stderr 命中强标记才判疑似失败。取 1：标记本身已足够强（行首锚定、区分大小写），
/// 再抬高门槛会漏掉最常见的单个 Python Traceback；放宽靠的是标记表，不是门槛。
pub const SUSPECTED_FAILURE_MIN_MARKER_LINES: usize = 1;
/// 行首（去掉前导空白后）出现即视为失败迹象的标记，区分大小写。
pub const SUSPECTED_MARKERS: &[&str] = &[
    "Traceback (most recent call last):",
    "error:",
    "error[E",
    "npm ERR!",
    "Build FAILED.",
    "编译失败",
    "构建失败",
];
/// 搜索类命令（首词；`git` 看第二个词）：没搜到返回 1。PowerShell 的 Select-String 没搜到不算失败，不在此列。
const SEARCH_COMMANDS: &[&str] = &["grep", "egrep", "fgrep", "rg", "ag", "findstr"];
/// 差异比较类命令：有差异返回 1。
const DIFF_COMMANDS: &[&str] = &["diff", "cmp", "fc"];
/// 任意工具带这些参数时，1 表示「检查发现了差异 / 需要修改」。
const CHECK_FLAGS: &[&str] = &["--check"];
/// `git diff` 带这些参数时有差异返回 1。
const GIT_DIFF_EXIT_FLAGS: &[&str] = &["--quiet", "--exit-code"];
const GIT: &str = "git";
const GIT_GREP: &str = "grep";
const GIT_DIFF: &str = "diff";
const EXE_SUFFIX: &str = ".exe";
/// 一行命令里分隔「段」的记号（最后一段决定退出码）。
const SEGMENT_SEPARATORS: &[&str] = &["&&", "||", ";", "\n", "&"];
const PIPE: char = '|';
const CMD_AMPERSAND: char = '&';
const CMD_ESCAPE: char = '^';

/// 本地 / 远端 oneshot 进程自己退出时的 outcome（含补充说明）。
pub fn oneshot(code: i32, shell: TerminalShellKind, command: &str, stderr: &str) -> ShellOutcome {
    let mut outcome = ShellOutcome::exited(code);
    let last = last_command_words(command);
    outcome.hint = conventional_hint(code, &last);
    if outcome.hint.is_none() && shell == TerminalShellKind::Cmd && has_cmd_chain(command) {
        outcome.hint = Some(ShellEndHint::CmdChain);
    }
    if shell == TerminalShellKind::PowerShell
        && code == CONVENTIONAL_FALSE_CODE
        && outcome.hint.is_none()
    {
        outcome.code_source = CodeSource::Collapsed;
    }
    outcome.suspected_failure = code == 0 && !is_search_or_diff(&last) && suspected(shell, stderr);
    outcome
}

/// PowerShell oneshot 状态旁路文件的内容（`routes/shell/oneshot_command/ps_status.rs`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PsExitStatus {
    /// 收尾脚本读到的 `$?`；None 表示收尾没跑（用户命令里的 `exit` / 终止错误提前结束了脚本）。
    pub epilogue_ok: Option<bool>,
    /// 脚本结束时的 `$LASTEXITCODE`；没有跑过原生程序时为 None。
    pub native_code: Option<i32>,
    /// 脚本是被 Agent 的 cd 失败停下的（退出事件写的第三行）。
    pub cd_stopped: bool,
}

/// 「管道被 `Select-Object -First` 掐断」留下的原生码（见 `ps_exit.rs`），不算失败。
const PIPELINE_CUT_CODE: i32 = -1;

/// 退出码 0 的 PowerShell oneshot：此前有原生命令返回非零码时补说明，退出码不改。
///
/// - 收尾没跑（脚本以不带码的 `exit` 结束）→ `hint=bare_exit` + 疑似失败：典型写法是
///   `cmd /c exit 3; if ($LASTEXITCODE) { "失败"; exit }`，脚本自己已经判了失败。命令里写了
///   `exit 0` 时按用户本意不标。
/// - 收尾跑了、最后一条成功 → `hint=native_masked`，只是说明：`findstr` 没搜到后接别的语句
///   这类写法很常见，不判失败。
/// - 原生码是 0 / -1 / 拿不到，或退出码本就非零：不标。
/// - 退出码 1 且本行被 cd 失败停下 → `hint=cd_failed`，码是真实的（不再标 `collapsed`）。
pub fn powershell_status(outcome: &mut ShellOutcome, status: Option<PsExitStatus>, command: &str) {
    let Some(status) = status else { return };
    if status.cd_stopped && outcome.code == Some(CONVENTIONAL_FALSE_CODE) {
        outcome.hint = Some(ShellEndHint::CdFailed);
        outcome.code_source = CodeSource::Process;
        return;
    }
    let Some(native) = status.native_code else {
        return;
    };
    if outcome.code != Some(0) || native == 0 || native == PIPELINE_CUT_CODE {
        return;
    }
    match status.epilogue_ok {
        Some(true) => outcome.hint = Some(ShellEndHint::NativeMasked),
        None if !has_explicit_zero_exit(command) => {
            outcome.hint = Some(ShellEndHint::BareExit);
            outcome.suspected_failure = true;
        }
        _ => return,
    }
    outcome.last_native_code = Some(native);
}

/// 命令里有显式的 `exit 0`（不区分大小写）。
fn has_explicit_zero_exit(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    lower.match_indices("exit").any(|(at, word)| {
        let before = lower[..at].chars().next_back();
        let rest = &lower[at + word.len()..];
        let digits = rest.trim_start_matches([' ', '\t']);
        before.is_none_or(|c| !c.is_ascii_alphanumeric() && !matches!(c, '_' | '-' | '$'))
            && digits.len() < rest.len()
            && digits.starts_with('0')
            && !digits[1..].starts_with(|c: char| c.is_ascii_alphanumeric())
    })
}

/// 决定退出码的那段命令（最后一段、管道的最后一节）的词，首词已小写并去掉路径与 `.exe`。
fn last_command_words(command: &str) -> Vec<String> {
    let mut segment = command.trim();
    for separator in SEGMENT_SEPARATORS {
        if let Some((_, tail)) = segment.rsplit_once(separator) {
            if !tail.trim().is_empty() {
                segment = tail.trim();
            }
        }
    }
    let piece = segment.rsplit(PIPE).next().unwrap_or(segment);
    let mut words: Vec<String> = piece.split_whitespace().map(str::to_string).collect();
    if let Some(first) = words.first_mut() {
        let lower = first
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        *first = lower
            .strip_suffix(EXE_SUFFIX)
            .map_or_else(|| lower.clone(), str::to_string);
    }
    words
}

fn conventional_hint(code: i32, words: &[String]) -> Option<ShellEndHint> {
    if code != CONVENTIONAL_FALSE_CODE {
        return None;
    }
    if is_search(words) {
        Some(ShellEndHint::NoMatch)
    } else if is_diff(words) {
        Some(ShellEndHint::HasDiff)
    } else {
        None
    }
}

fn is_search(words: &[String]) -> bool {
    match words {
        [first, second, ..] if first == GIT => second == GIT_GREP,
        [first, ..] => SEARCH_COMMANDS.contains(&first.as_str()),
        [] => false,
    }
}

fn is_diff(words: &[String]) -> bool {
    let has_flag = |flags: &[&str]| words.iter().any(|w| flags.contains(&w.as_str()));
    match words {
        [first, second, ..] if first == GIT && second == GIT_DIFF => {
            has_flag(GIT_DIFF_EXIT_FLAGS) || has_flag(CHECK_FLAGS)
        }
        [first, ..] => DIFF_COMMANDS.contains(&first.as_str()) || has_flag(CHECK_FLAGS),
        [] => false,
    }
}

fn is_search_or_diff(words: &[String]) -> bool {
    is_search(words) || is_diff(words)
}

/// CMD 里出现单个 `&`（不是 `&&`，也不是 `^&` 转义）。引号内的 `&` 不算。
fn has_cmd_chain(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut quoted = false;
    for (i, &c) in chars.iter().enumerate() {
        if c == '"' {
            quoted = !quoted;
        }
        if quoted || c != CMD_AMPERSAND {
            continue;
        }
        let prev = i.checked_sub(1).map(|p| chars[p]);
        let next = chars.get(i + 1).copied();
        if prev != Some(CMD_AMPERSAND) && prev != Some(CMD_ESCAPE) && next != Some(CMD_AMPERSAND) {
            return true;
        }
    }
    false
}

fn suspected(shell: TerminalShellKind, stderr: &str) -> bool {
    let powershell = shell == TerminalShellKind::PowerShell;
    stderr
        .lines()
        .map(str::trim_start)
        .filter(|line| {
            SUSPECTED_MARKERS.iter().any(|m| line.starts_with(m))
                || (powershell && is_powershell_error_record(line))
        })
        .count()
        >= SUSPECTED_FAILURE_MIN_MARKER_LINES
}

/// PowerShell 错误记录的 `+ FullyQualifiedErrorId : …` 行（已去行首空白）；原生程序 stderr
/// 被包成的 `NativeCommandError` 不算。
fn is_powershell_error_record(line: &str) -> bool {
    line.starts_with(POWERSHELL_ERROR_RECORD_MARKER)
        && !line.contains(POWERSHELL_NATIVE_STDERR_ERROR_ID)
}

#[cfg(test)]
#[path = "annotate_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "annotate_ps_status_tests.rs"]
mod ps_status_tests;
