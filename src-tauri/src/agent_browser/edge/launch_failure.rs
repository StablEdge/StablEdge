//! 浏览器起不来时的线索整理：读它自己的输出（stderr 日志尾部），把单次启动的失败转成工具错误，
//! 以及 Linux 上给人看的报错句。从 [`super::process`] 拆出。
//!
//! Windows 上的报错句和错误码在 `codes.rs`（写的是 Edge），由 [`super::launch_plan`] 拼；
//! Linux 上驱动的是 Google Chrome 或 Chromium，句子里要写它的名字，也没有 Edge 更新挂起这一支，所以 Linux 版的
//! 句子放在这里，经 `launch_plan` 对外提供，调用方不用分平台。

use super::super::AgentBrowserError;
#[cfg(target_os = "linux")]
use super::child::is_unknown_exit_code;
#[cfg(target_os = "linux")]
use super::codes;
#[cfg(target_os = "linux")]
use super::flavor::BROWSER;
use super::launch_plan::LaunchFailure;
use std::path::Path;

/// 失败时带进日志/错误里的 stderr 尾部长度。
const STDERR_TAIL_BYTES: usize = 2000;

/// 不经兜底、直接用单次启动结果的调用方（Linux 上的专用 Chrome）把失败交给工具层：超时仍是
/// 超时，其余都是那句给人看的说明。
impl From<LaunchFailure> for AgentBrowserError {
    fn from(failure: LaunchFailure) -> Self {
        match failure {
            LaunchFailure::Timeout(secs) => AgentBrowserError::Timeout(secs),
            other => AgentBrowserError::Internal(other.to_string()),
        }
    }
}

impl LaunchFailure {
    /// 是不是「这个资料目录已经有另一个实例占着」：管道断开且退出码属于移交类。新进程要么报 21，
    /// 要么把启动请求转给占着目录的那个实例后干净退出。Windows 上干净退出还可能是降权重启或
    /// 更新挂起，所以这个判断只给不换目录重试的调用方（Linux 上的专用 Chrome）用。
    // 非 Linux 上没有专用 Chrome，只剩单测在用。
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub(super) fn profile_busy(&self) -> bool {
        self.is_handoff()
    }
}

/// 读 stderr 日志末尾若干字节，压成单行方便进结构化日志。读不到返回空串。
pub(super) fn read_tail(path: &Path) -> String {
    let Ok(bytes) = std::fs::read(path) else {
        return String::new();
    };
    let start = bytes.len().saturating_sub(STDERR_TAIL_BYTES);
    String::from_utf8_lossy(&bytes[start..])
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" | ")
}

/// 「启动后断开了调试管道」的完整说明。`exit_code` 是 `None`（还没退出）或占位值（退出了但
/// 拿不到状态）时都写成「未知」，不把占位的数字原样给人看。
#[cfg(target_os = "linux")]
pub(super) fn pipe_closed_message(exit_code: Option<u32>, stderr_tail: &str) -> String {
    let exit_code = exit_code.filter(|code| !is_unknown_exit_code(*code));
    format!(
        "{BROWSER} 启动后断开了调试管道（退出码 {}{}）。{}",
        exit_code.map_or_else(
            || codes::EXIT_CODE_UNKNOWN.to_string(),
            |code| code.to_string()
        ),
        exit_code
            .and_then(|code| explain_exit_code(code as i32))
            .map(|why| format!("{}{why}", codes::WHY_SEPARATOR))
            .unwrap_or_default(),
        if stderr_tail.is_empty() {
            String::new()
        } else {
            format!("{BROWSER} 输出：{stderr_tail}")
        }
    )
}

/// 已知的 Chromium 退出码释义，用来把「exit code: N」翻译成人能看懂的原因。退出码与 Windows 共用
/// `codes.rs` 里的定义，释义里写的是 [`BROWSER`]。
#[cfg(target_os = "linux")]
fn explain_exit_code(code: i32) -> Option<String> {
    match code {
        codes::EXIT_NORMAL => Some(format!(
            "进程正常退出，通常意味着它把启动请求移交给了另一个 {BROWSER} 实例，或降权重启了自己"
        )),
        codes::EXIT_PROCESS_NOTIFIED => {
            Some(format!("该 profile 目录正被另一个 {BROWSER} 实例占用"))
        }
        _ => None,
    }
}

/// 换干净 profile 后仍失败的汇总报错。Linux 上没有「退出 Edge 后台进程」那条下一步建议可给。
#[cfg(target_os = "linux")]
pub(super) fn launch_failed_message(
    profile_dir: &Path,
    fallback: &Path,
    first: &LaunchFailure,
    second: &LaunchFailure,
) -> String {
    format!(
        "{BROWSER} 启动失败。原 profile（{}）：{first}；换用干净 profile（{}）后仍失败：{second}",
        profile_dir.display(),
        fallback.display(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG_NAME: &str = "stderr.log";
    const PROFILE_BUSY_EXIT: u32 = 21;
    const HANDED_OVER_EXIT: u32 = 0;
    /// 一个没有释义的退出码。
    const UNEXPLAINED_EXIT: u32 = 5;
    const STARTUP_SECS: u64 = 1;

    #[test]
    fn read_tail_keeps_the_end_of_the_log_on_one_line() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join(LOG_NAME);
        assert_eq!(read_tail(&log), "", "missing log must not be an error");

        std::fs::write(&log, "first\n\n  second  \nthird\n").unwrap();
        assert_eq!(read_tail(&log), "first | second | third");

        let long = "x".repeat(STDERR_TAIL_BYTES * 2);
        std::fs::write(&log, &long).unwrap();
        assert_eq!(read_tail(&log).len(), STDERR_TAIL_BYTES);
    }

    /// 两个退出码算「目录被占」；没有退出码（还没退出）、别的退出码和超时都不算。
    #[test]
    fn only_the_two_handed_over_exit_codes_count_as_a_busy_profile() {
        let closed = |exit_code| LaunchFailure::pipe_closed(exit_code, String::new());
        assert!(closed(Some(PROFILE_BUSY_EXIT)).profile_busy());
        assert!(closed(Some(HANDED_OVER_EXIT)).profile_busy());
        assert!(!closed(Some(UNEXPLAINED_EXIT)).profile_busy());
        assert!(!closed(None).profile_busy());
        assert!(!LaunchFailure::Timeout(STARTUP_SECS).profile_busy());
        assert!(!LaunchFailure::Other(String::new()).profile_busy());
    }

    #[test]
    fn a_launch_failure_converts_into_a_timeout_or_its_message() {
        let timeout = AgentBrowserError::from(LaunchFailure::Timeout(STARTUP_SECS));
        assert!(matches!(timeout, AgentBrowserError::Timeout(STARTUP_SECS)));
        for failure in [
            LaunchFailure::pipe_closed(Some(UNEXPLAINED_EXIT), "closed".to_string()),
            LaunchFailure::Other("closed".to_string()),
        ] {
            let error = AgentBrowserError::from(failure);
            assert!(matches!(error, AgentBrowserError::Internal(ref m) if m == "closed"));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn known_chromium_exit_codes_are_explained() {
        // 这两个是实测过的：21 = profile 被占，0 = 干净退出（移交/降权重启）。
        assert!(explain_exit_code(0).is_some());
        assert!(explain_exit_code(21).is_some());
        assert!(explain_exit_code(-1073741819).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_message_names_the_browser_the_exit_code_and_its_reason() {
        let message = pipe_closed_message(Some(PROFILE_BUSY_EXIT), "");
        assert!(message.starts_with(BROWSER));
        assert!(message.contains("退出码 21，"));
        assert!(message.ends_with("）。"), "no output section: {message}");

        let plain = pipe_closed_message(Some(UNEXPLAINED_EXIT), "");
        assert!(plain.contains("（退出码 5）"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_missing_exit_code_reads_as_unknown() {
        let message = pipe_closed_message(None, "");
        assert!(message.contains("（退出码 未知）"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_browsers_own_output_is_appended_when_there_is_any() {
        let message = pipe_closed_message(None, "boom | bang");
        assert!(message.ends_with("输出：boom | bang"));
    }

    /// Linux 上的汇总报错：写 Chrome 的名字、两次原因都在，不出现 Edge 的说法。
    #[cfg(target_os = "linux")]
    #[test]
    fn the_linux_retry_message_names_chrome_and_carries_both_reasons() {
        let first = LaunchFailure::pipe_closed(
            Some(PROFILE_BUSY_EXIT),
            pipe_closed_message(Some(PROFILE_BUSY_EXIT), "tail"),
        );
        let second = LaunchFailure::Other("boom".to_string());
        let message = launch_failed_message(
            Path::new("/p/thread-1"),
            Path::new("/p/thread-1.retry"),
            &first,
            &second,
        );
        assert!(message.starts_with(BROWSER), "{message}");
        assert!(message.contains("/p/thread-1.retry") && message.contains("boom"));
        assert!(message.contains("退出码 21"));
        for edge_word in ["Edge", "msedge", "EdgeUpdate"] {
            assert!(!message.contains(edge_word), "{message}");
        }
    }
}
