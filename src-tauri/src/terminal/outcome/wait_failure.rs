//! 后台 wait 的「出错立即唤醒」：在新输出里找失败迹象，找到就让 wait 提前返回（进程不动）。
//!
//! 只在调用方显式要求时启用（`terminal_wait` 的 `wake_on_failure`，sidecar 的后台等待传）；前台 wait、
//! focus 盯梢不传，行为不变。门槛分两档，比 oneshot 的疑似失败（[`super::annotate`]）更保守：
//!
//! - 强标记（[`STRONG_MARKERS`]，行首锚定、区分大小写）：**1 行**就唤醒。Traceback、`npm ERR!`、
//!   `Build FAILED.`、Rust `error[E…]`、中文的编译 / 构建失败，出现即说明这次运行出了问题。
//! - 弱标记（`error:` 与 PowerShell 错误记录行）：累计 [`WAIT_FAILURE_WAKE_MIN_LINES`] 行才唤醒。长跑进程
//!   （dev server、watch）的日志里零星出现 `error:` 很常见，唤醒会打断模型，门槛要更高。
//!
//! 唤醒后调用方拿新游标继续等，同一批错误不会重复唤醒。

use crate::terminal::constants::{
    POWERSHELL_ERROR_RECORD_MARKER, POWERSHELL_NATIVE_STDERR_ERROR_ID,
};

/// 弱标记累计到这么多行才唤醒。
pub const WAIT_FAILURE_WAKE_MIN_LINES: usize = 3;
/// 出现 1 行就唤醒的强标记（行首，去掉前导空白后比较）。
pub const STRONG_MARKERS: &[&str] = &[
    "Traceback (most recent call last):",
    "error[E",
    "npm ERR!",
    "Build FAILED.",
    "编译失败",
    "构建失败",
];
/// 需要累计 [`WAIT_FAILURE_WAKE_MIN_LINES`] 行的弱标记。
const WEAK_MARKERS: &[&str] = &["error:"];
/// 送回去的失败行最多这么多字符（超出截断并加省略号）。
pub const FAILURE_LINE_MAX_CHARS: usize = 300;
const ELLIPSIS: char = '…';

/// 新输出（已去掉 ANSI 与回显）里达到唤醒门槛时返回代表行：有强标记取第一条强标记行，
/// 否则取第一条弱标记行；没到门槛返回 None。
pub fn failure_line(text: &str) -> Option<String> {
    let mut first_weak: Option<&str> = None;
    let mut weak_lines = 0usize;
    for line in text.lines().map(str::trim) {
        if STRONG_MARKERS.iter().any(|m| line.starts_with(m)) {
            return Some(clip(line));
        }
        if is_weak(line) {
            weak_lines += 1;
            first_weak.get_or_insert(line);
        }
    }
    (weak_lines >= WAIT_FAILURE_WAKE_MIN_LINES)
        .then_some(first_weak)
        .flatten()
        .map(clip)
}

fn is_weak(line: &str) -> bool {
    WEAK_MARKERS.iter().any(|m| line.starts_with(m))
        || (line.starts_with(POWERSHELL_ERROR_RECORD_MARKER)
            && !line.contains(POWERSHELL_NATIVE_STDERR_ERROR_ID))
}

fn clip(line: &str) -> String {
    if line.chars().count() <= FAILURE_LINE_MAX_CHARS {
        return line.to_string();
    }
    let mut out: String = line.chars().take(FAILURE_LINE_MAX_CHARS).collect();
    out.push(ELLIPSIS);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strong_marker_wakes_on_one_line() {
        for text in [
            "starting\nTraceback (most recent call last):\n  File x",
            "  npm ERR! code ELIFECYCLE",
            "error[E0308]: mismatched types",
            "Build FAILED.",
            "前端编译失败了\n编译失败：缺少依赖",
        ] {
            assert!(failure_line(text).is_some(), "{text}");
        }
        assert_eq!(
            failure_line("ok\n  npm ERR! code 1\nerror: x").as_deref(),
            Some("npm ERR! code 1")
        );
    }

    #[test]
    fn weak_markers_need_three_lines() {
        assert_eq!(failure_line("error: a\nerror: b"), None);
        assert_eq!(
            failure_line("error: a\nok\nerror: b\nerror: c").as_deref(),
            Some("error: a")
        );
        let records = format!(
            "{m} : PathNotFound\n{m} : PathNotFound\n{m} : PathNotFound",
            m = POWERSHELL_ERROR_RECORD_MARKER
        );
        assert!(failure_line(&records).is_some());
    }

    #[test]
    fn non_markers_and_native_stderr_records_do_not_wake() {
        let native = format!(
            "{m} : {id}\n{m} : {id}\n{m} : {id}",
            m = POWERSHELL_ERROR_RECORD_MARKER,
            id = POWERSHELL_NATIVE_STDERR_ERROR_ID
        );
        for text in [
            "",
            "compiled successfully",
            "warning: unused\nno errors: 0",
            "Error: capitalised is not anchored here\nERROR: neither",
            "the build failed? no: 编译成功",
            native.as_str(),
        ] {
            assert_eq!(failure_line(text), None, "{text}");
        }
    }

    #[test]
    fn long_lines_are_clipped() {
        let long = format!("npm ERR! {}", "x".repeat(FAILURE_LINE_MAX_CHARS * 2));
        let line = failure_line(&long).expect("strong");
        assert_eq!(line.chars().count(), FAILURE_LINE_MAX_CHARS + 1);
        assert!(line.ends_with(ELLIPSIS));
    }
}
