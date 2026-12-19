//! 读懂更新安装小程序（`stabledge-update-helper`）的结果：退出码加标准输出最后那一行 JSON。
//!
//! 纯函数，不起进程，所有平台都编进单测。契约在小程序的 `report.rs`：码只加不改，
//! 不认识的码按「其他错误」处理；pkexec 自己的 126、127 和小程序的码不重叠。
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use serde_json::Value;

use super::codes::linux as codes;
use super::linux_constants::{
    DETAIL_MAX_CHARS, HELPER_ALREADY_RUNNING, HELPER_BAD_PACKAGE, HELPER_BAD_REQUEST,
    HELPER_BAD_SIGNATURE, HELPER_BAD_SYSTEM_STATE, HELPER_INSTALL_FAILED,
    HELPER_INSTALL_INCOMPLETE, HELPER_NOT_NEWER, HELPER_NO_SPACE, HELPER_OK, HELPER_PACKAGE_HELD,
    HELPER_PKG_MANAGER_BUSY, HELPER_UNKNOWN_KEY, PKEXEC_CANCELLED, PKEXEC_NOT_AUTHORIZED,
    REPORT_FIELD_CODE, REPORT_FIELD_DETAIL, REPORT_FIELD_VERSION, REPORT_SCHEMA_VERSION,
};

/// 没装上的原因。小程序的每一种失败各一个，再加上 pkexec 和「看不懂」三种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InstallFailure {
    BadRequest,
    BadSignature,
    BadPackage,
    NotNewer,
    SystemState,
    UnknownKey,
    PackageHeld,
    PkgManagerBusy,
    InstallFailed,
    NoSpace,
    InstallIncomplete,
    HelperBusy,
    AuthCancelled,
    AuthFailed,
    UnknownResult,
}

impl InstallFailure {
    /// 小程序的失败码换成这里的分类；0 和不认识的码返回 `None`。
    fn from_helper_code(code: i64) -> Option<Self> {
        let failure = match code {
            HELPER_BAD_REQUEST => Self::BadRequest,
            HELPER_BAD_SIGNATURE => Self::BadSignature,
            HELPER_BAD_PACKAGE => Self::BadPackage,
            HELPER_NOT_NEWER => Self::NotNewer,
            HELPER_BAD_SYSTEM_STATE => Self::SystemState,
            HELPER_UNKNOWN_KEY => Self::UnknownKey,
            HELPER_PACKAGE_HELD => Self::PackageHeld,
            HELPER_PKG_MANAGER_BUSY => Self::PkgManagerBusy,
            HELPER_INSTALL_FAILED => Self::InstallFailed,
            HELPER_NO_SPACE => Self::NoSpace,
            HELPER_INSTALL_INCOMPLETE => Self::InstallIncomplete,
            HELPER_ALREADY_RUNNING => Self::HelperBusy,
            _ => return None,
        };
        Some(failure)
    }

    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::BadRequest => codes::UPDATE_LINUX_BAD_REQUEST,
            Self::BadSignature => codes::UPDATE_LINUX_BAD_SIGNATURE,
            Self::BadPackage => codes::UPDATE_LINUX_BAD_PACKAGE,
            Self::NotNewer => codes::UPDATE_LINUX_NOT_NEWER,
            Self::SystemState => codes::UPDATE_LINUX_SYSTEM_STATE,
            Self::UnknownKey => codes::UPDATE_LINUX_UNKNOWN_KEY,
            Self::PackageHeld => codes::UPDATE_LINUX_PACKAGE_HELD,
            Self::PkgManagerBusy => codes::UPDATE_LINUX_PKG_MANAGER_BUSY,
            Self::InstallFailed => codes::UPDATE_LINUX_INSTALL_FAILED,
            Self::NoSpace => codes::UPDATE_LINUX_NO_SPACE,
            Self::InstallIncomplete => codes::UPDATE_LINUX_INSTALL_INCOMPLETE,
            Self::HelperBusy => codes::UPDATE_LINUX_HELPER_BUSY,
            Self::AuthCancelled => codes::UPDATE_LINUX_AUTH_CANCELLED,
            Self::AuthFailed => codes::UPDATE_LINUX_AUTH_FAILED,
            Self::UnknownResult => codes::UPDATE_LINUX_UNKNOWN_RESULT,
        }
    }

    /// 原样马上再点一次有没有可能成功。包管理器被占用（20）不算：小程序已经等了 300 秒，
    /// 要用户过一阵子自己再点，任何地方都不该据此自动重试。
    pub(crate) fn retryable(self) -> bool {
        matches!(
            self,
            Self::InstallFailed | Self::HelperBusy | Self::AuthCancelled
        )
    }

    /// 这份安装包本身不能用（签名、包、版本不对），宿主丢掉它，下次重新下载。
    pub(crate) fn discards_package(self) -> bool {
        matches!(self, Self::BadSignature | Self::BadPackage | Self::NotNewer)
    }

    /// 小程序在这两种结果里带包管理器的输出，界面要显示出来。
    pub(crate) fn carries_detail(self) -> bool {
        matches!(self, Self::InstallFailed | Self::InstallIncomplete)
    }

    /// 写进错误信息的固定文字；界面按码给本地化文案，这句只进日志和兜底显示。
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::BadRequest => "更新安装程序拒绝了这次请求",
            Self::BadSignature => "更新安装包签名校验失败，需要重新下载",
            Self::BadPackage => "更新安装包不是本应用的安装包，需要重新下载",
            Self::NotNewer => "更新安装包的版本不比已安装的高",
            Self::SystemState => "系统里已安装的应用状态不对，请到官网下载后手动安装",
            Self::UnknownKey => "更新安装包的签名密钥不被认可，请到官网下载后手动安装",
            Self::PackageHeld => "这个软件包被锁定为不升级",
            Self::PkgManagerBusy => "系统正在安装别的软件，请稍后再试",
            Self::InstallFailed => "安装失败，已安装的旧版本未改动",
            Self::NoSpace => "磁盘空间不足",
            Self::InstallIncomplete => "安装没有完成，请到官网下载后手动安装",
            Self::HelperBusy => "已有一次更新安装在进行，请稍后再试",
            Self::AuthCancelled => "已取消管理员授权",
            Self::AuthFailed => "没有拿到管理员授权",
            Self::UnknownResult => "更新安装程序没有返回可识别的结果",
        }
    }
}

/// 一次安装的结论。`detail` 是清洗过的包管理器输出，可以是空串。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum HelperOutcome {
    Installed {
        detail: String,
    },
    Failed {
        failure: InstallFailure,
        detail: String,
    },
}

/// 小程序写出的那一行，只取宿主要用的字段。
struct Report {
    code: i64,
    detail: String,
}

/// 由退出码（被信号杀掉时为 `None`）和标准输出得出结论。
///
/// - 只认标准输出最后一个非空行，且必须是 `v` 为 1 的 JSON 对象，`code` 是整数。
/// - `code` 为 0 时退出码也必须是 0 才算装好；两边对不上按「看不懂」处理，不重启。
/// - 没有看得懂的结果时才看 pkexec 的 126、127；其余一律「看不懂」。
pub(crate) fn parse_outcome(exit: Option<i32>, stdout: &[u8]) -> HelperOutcome {
    let Some(report) = last_report(stdout) else {
        let failure = match exit {
            Some(PKEXEC_CANCELLED) => InstallFailure::AuthCancelled,
            Some(PKEXEC_NOT_AUTHORIZED) => InstallFailure::AuthFailed,
            _ => InstallFailure::UnknownResult,
        };
        return HelperOutcome::Failed {
            failure,
            detail: String::new(),
        };
    };
    if report.code == HELPER_OK {
        if exit.is_some_and(|code| i64::from(code) == HELPER_OK) {
            return HelperOutcome::Installed {
                detail: report.detail,
            };
        }
        return HelperOutcome::Failed {
            failure: InstallFailure::UnknownResult,
            detail: report.detail,
        };
    }
    let failure =
        InstallFailure::from_helper_code(report.code).unwrap_or(InstallFailure::UnknownResult);
    HelperOutcome::Failed {
        failure,
        detail: report.detail,
    }
}

fn last_report(stdout: &[u8]) -> Option<Report> {
    let text = String::from_utf8_lossy(stdout);
    let line = text.lines().map(str::trim).rfind(|line| !line.is_empty())?;
    let value: Value = serde_json::from_str(line).ok()?;
    let object = value.as_object()?;
    if object.get(REPORT_FIELD_VERSION)?.as_u64()? != REPORT_SCHEMA_VERSION {
        return None;
    }
    let code = object.get(REPORT_FIELD_CODE)?.as_i64()?;
    let detail = object
        .get(REPORT_FIELD_DETAIL)
        .and_then(Value::as_str)
        .map(clean_text)
        .unwrap_or_default();
    Some(Report { code, detail })
}

/// 控制字符换成空格，只留前 [`DETAIL_MAX_CHARS`] 个字符。小程序已经清洗过，这里再兜一层：
/// 新版小程序（应用开着时用户自己升了包）写出什么样的 `detail` 这边管不着。
pub(crate) fn clean_text(raw: &str) -> String {
    raw.chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .take(DETAIL_MAX_CHARS)
        .collect()
}

/// 小程序的标准错误记日志时用：只留最后 [`DETAIL_MAX_CHARS`] 个字符。
pub(crate) fn log_excerpt(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim_end();
    let skip = trimmed.chars().count().saturating_sub(DETAIL_MAX_CHARS);
    clean_text(&trimmed.chars().skip(skip).collect::<String>())
}

#[cfg(test)]
#[path = "helper_outcome_tests.rs"]
mod tests;
