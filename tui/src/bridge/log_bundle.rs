//! `stabledge-tui --log-bundle [目录]`：打一个日志包交给支持人员，打完就退出。
//!
//! - 有宿主在跑：连桥发 `diag.log_bundle`，由宿主写包（一次性请求，见 [`super::call_once`]）。
//! - 没有宿主：调同目录的纯终端宿主 `stabledge-host --log-bundle <目录>`。它只读日志与崩溃目录、
//!   不拿宿主锁、不起 sidecar、不连桥，写完包就退出（宿主 `src-tauri/src/diag/cli.rs`）。
//!   找不到纯终端宿主（比如只装了图形版）时不去拉图形版，只提示先打开终端版再用 `/diag bundle`。
//!
//! 目录默认当前目录；相对路径按当前目录补成绝对路径，必须已存在。

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

use super::spawn::{host_exe, HostKind};
use super::{try_bridge, OnceError};
use crate::handshake::Failure;
use crate::i18n::t;
use crate::protocol::{codes, methods};

/// 命令行参数（宿主 `src-tauri/src/diag/cli.rs` 有同名常量）。
pub const LOG_BUNDLE_ARG: &str = "--log-bundle";
/// 等宿主写包最多多久：宿主最多收 32 MiB 日志再压缩，慢盘上也够。
const BUNDLE_TIMEOUT: Duration = Duration::from_secs(90);
/// `diag.log_bundle` 的目录参数（宿主 `protocol_settings.rs` 的 `fields::DIR`）。
const DIR_FIELD: &str = "dir";
/// 离线宿主没给错误码时文案里的占位。
const UNKNOWN_CODE: &str = "?";
pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 1;

/// 帮助里 `--log-bundle` 那一行的说明（按当前语言）。
pub fn help() -> String {
    t("tui:cli.logBundle")
}

/// 命令行里的 `--log-bundle [目录]`（纯函数）：`None` 是没有这个参数；`Some(None)` 是有但没给目录
/// （后面没有参数或跟的是别的开关）。
pub fn requested_dir(args: &[String]) -> Option<Option<PathBuf>> {
    let at = args.iter().position(|arg| arg == LOG_BUNDLE_ARG)?;
    Some(
        args.get(at + 1)
            .filter(|next| !next.starts_with("--"))
            .map(PathBuf::from),
    )
}

/// 没给目录用当前目录，相对路径补成绝对路径；当前目录取不到时原样返回（随后按目录不合法处理）。
fn target_dir(requested: Option<PathBuf>) -> PathBuf {
    let cwd = std::env::current_dir().ok();
    match (requested, cwd) {
        (Some(dir), _) if dir.is_absolute() => dir,
        (Some(dir), Some(cwd)) => cwd.join(dir),
        (Some(dir), None) => dir,
        (None, Some(cwd)) => cwd,
        (None, None) => PathBuf::new(),
    }
}

/// 写包结果（`LogBundleResult` 的 JSON）→ 一行（`/diag bundle` 也用）。
pub(crate) fn bundle_text(reply: &Value) -> String {
    let files = reply["files"].as_array().map_or(0, Vec::len);
    let key = if reply["truncated"].as_bool() == Some(true) {
        "tui:diag.bundleWrittenTruncated"
    } else {
        "tui:diag.bundleWritten"
    };
    t!(
        key,
        path = reply["path"].as_str().unwrap_or_default(),
        count = files
    )
}

/// 宿主报的错误码 → 给用户看的话（纯函数）。
pub(super) fn failure_text(code: &str) -> String {
    if code == codes::DIAG_DIR_INVALID {
        t("tui:bridge.diagDirInvalid")
    } else {
        let code = if code.is_empty() { UNKNOWN_CODE } else { code };
        t!("tui:cli.logBundleFailed", error = code)
    }
}

/// 离线宿主的输出 → 写包结果或错误码（纯函数）。成功时取标准输出最后一个非空行的 JSON，
/// 失败时取标准错误第一行（宿主只打错误码）。
pub(super) fn offline_outcome(success: bool, stdout: &str, stderr: &str) -> Result<Value, String> {
    if success {
        let reply = stdout
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .and_then(|line| serde_json::from_str::<Value>(line.trim()).ok())
            .filter(|reply| reply["path"].is_string());
        if let Some(reply) = reply {
            return Ok(reply);
        }
    }
    Err(stderr.lines().next().unwrap_or_default().trim().to_owned())
}

/// 执行 `--log-bundle`，返回退出码。结果打一行到标准输出（失败打到标准错误）。
pub fn run(requested: Option<PathBuf>) -> i32 {
    let dir = target_dir(requested);
    let outcome = match try_bridge() {
        Ok((mut bridge, _hello)) => {
            let params = json!({ DIR_FIELD: dir.to_string_lossy() });
            match bridge.call_once(methods::DIAG_LOG_BUNDLE, params, BUNDLE_TIMEOUT) {
                Ok(reply) => Ok(reply),
                Err(OnceError::Remote(error)) if error.code == codes::UNKNOWN_METHOD => {
                    Err(t("tui:cli.logBundleUpgrade"))
                }
                Err(OnceError::Remote(error)) => Err(error.to_string()),
                Err(OnceError::Closed) => Err(failure_text("")),
                Err(OnceError::Io(error)) => Err(t!("tui:cli.logBundleFailed", error = error)),
            }
        }
        Err(Failure::Incompatible(hint)) => Err(hint),
        Err(Failure::Retry(_)) => offline(&dir),
    };
    match outcome {
        Ok(reply) => {
            println!("{}", bundle_text(&reply));
            EXIT_OK
        }
        Err(message) => {
            eprintln!("{message}");
            EXIT_FAILED
        }
    }
}

/// 没有宿主在跑：调同目录的纯终端宿主打包（隐藏窗口、不脱离 job，等它退出）。
fn offline(dir: &std::path::Path) -> Result<Value, String> {
    let exe = host_exe()
        .filter(|exe| exe.kind == HostKind::Headless)
        .ok_or_else(|| t("tui:cli.logBundleNoHost"))?;
    let mut command = Command::new(&exe.path);
    command.arg(LOG_BUNDLE_ARG).arg(dir);
    crate::no_window::apply_std(&mut command, false);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|error| t!("tui:cli.logBundleFailed", error = error))?;
    offline_outcome(
        output.status.success(),
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
    )
    .map_err(|code| failure_text(&code))
}

#[cfg(test)]
#[path = "log_bundle_tests.rs"]
mod tests;
