//! 认启动器自己的报错行。从 `linux.rs` 原样搬出来的，说明见那个文件开头的「启动器自己失败」一节：
//! 这一行可以被目标程序伪造，认出来之后只能把这次调用报成失败、把码记进日志。

use super::super::linux_probe::CODE_UNRECOGNIZED;
use super::LAUNCHER_FAILED_EXIT;

const LAUNCHER_ERROR_PREFIX: &str = "stabledge-sandbox: ";
const LAUNCHER_CODE_END: char = ':';
/// 启动器「不认识这个选项」的码（启动器 `error.rs` 的 `ArgUnknown`）。
const CODE_ARG_UNKNOWN: &str = "SBX_ARG_UNKNOWN";
const OPTION_NAME_PREFIX: &str = "--";
/// 记进日志的选项名的长度上限（含前面的 `--`），比现有最长的选项名宽裕。
const OPTION_NAME_MAX_LEN: usize = 32;

/// 启动器报错行里的两段。都没校验过：码进日志前要过 `log_safe_code`，说明只经 [`Self::unknown_option`] 用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct LauncherFailure<'a> {
    pub(super) code: &'a str,
    /// 码后面的说明（只取报错行这一行，去掉两头空白），没有就是空串。
    pub(super) detail: &'a str,
}

impl<'a> LauncherFailure<'a> {
    /// 启动器说不认识的那个选项，可以进日志的写法。码不是 `SBX_ARG_UNKNOWN` 时没有这一项。
    ///
    /// 报错行可以被目标程序伪造，所以只认选项名的写法（`--` 加小写字母、数字、连字符，和启动器
    /// `args.rs` 的判断一致）且不超长度上限；其余的记成 `UNRECOGNIZED`，原文不进日志。
    pub(super) fn unknown_option(&self) -> Option<&'a str> {
        if self.code != CODE_ARG_UNKNOWN {
            return None;
        }
        if is_option_name(self.detail) {
            Some(self.detail)
        } else {
            Some(CODE_UNRECOGNIZED)
        }
    }
}

/// 选项名的写法：`--` 加至少一个小写字母、数字或连字符，总长不超过上限。
fn is_option_name(text: &str) -> bool {
    let Some(name) = text.strip_prefix(OPTION_NAME_PREFIX) else {
        return false;
    };
    let allowed = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-';
    text.len() <= OPTION_NAME_MAX_LEN && !name.is_empty() && name.bytes().all(allowed)
}

/// 认启动器的报错行：退出码是 125，并且 stderr 以报错行的前缀开头，两样都满足才算。
pub(super) fn launcher_failure(exit_code: i32, stderr: &str) -> Option<LauncherFailure<'_>> {
    if exit_code != LAUNCHER_FAILED_EXIT {
        return None;
    }
    let rest = stderr.strip_prefix(LAUNCHER_ERROR_PREFIX)?;
    let line = rest.lines().next().unwrap_or("");
    let (code, detail) = line.split_once(LAUNCHER_CODE_END).unwrap_or((line, ""));
    Some(LauncherFailure {
        code,
        detail: detail.trim(),
    })
}
