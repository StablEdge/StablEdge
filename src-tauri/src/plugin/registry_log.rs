//! 插件注册表（SQLite）失败的诊断日志。
//!
//! 对前端仍只回 `PLUGIN_INSTALL_FAILED` / `PLUGIN_REGISTRY_FAILED` 这类稳定码；原始
//! rusqlite 错误只进本地日志，否则排查「装插件偶发失败」时连是不是 busy 都无从判断。
//! SQLite 的错误文本可能带上数据库文件路径（含用户名），写日志前必须脱敏。

use rusqlite::ErrorCode;

/// 替换掉疑似路径片段的占位符。
const REDACTED_PATH: &str = "<path>";
/// 盘符形如 `C:`：首字符为 ASCII 字母，第二个字符为冒号。
const DRIVE_SEPARATOR: char = ':';
/// SQLite 扩展码的低 8 位即主码；`ErrorCode` 枚举没有显式判别值，不能直接 `as i32`。
const PRIMARY_CODE_MASK: i32 = 0xff;
const PATH_SEPARATORS: [char; 2] = ['\\', '/'];
/// 调用方没有 plugin_id 上下文时的占位值。
pub(crate) const UNKNOWN_PLUGIN_ID: &str = "-";

/// 日志里的 `op` 字段取值，便于按失败步骤检索。
pub(crate) mod ops {
    pub const REGISTRY: &str = "registry";
    pub const INSTALL_LOOKUP: &str = "install.lookup";
    /// 安装时四张注册表的单个 IMMEDIATE 事务。
    pub const INSTALL_TX: &str = "install.tx";
}

/// 注册表错误的结构化日志字段；抽成纯数据便于单测断言。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RegistryErrorFields {
    pub sqlite_code: Option<i32>,
    pub extended_code: Option<i32>,
    pub busy: bool,
    pub detail: String,
}

pub(crate) fn registry_error_fields(error: &rusqlite::Error) -> RegistryErrorFields {
    let (sqlite_code, extended_code, busy) = match error {
        rusqlite::Error::SqliteFailure(inner, _) => (
            Some(inner.extended_code & PRIMARY_CODE_MASK),
            Some(inner.extended_code),
            matches!(
                inner.code,
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked
            ),
        ),
        _ => (None, None, false),
    };
    RegistryErrorFields {
        sqlite_code,
        extended_code,
        busy,
        detail: redact_paths(&error.to_string()),
    }
}

/// 记录一次注册表失败；不改变错误本身，调用方照常返回原错误。
pub(crate) fn log_registry_error(op: &str, plugin_id: &str, error: &rusqlite::Error) {
    let fields = registry_error_fields(error);
    tracing::warn!(
        op,
        plugin_id,
        sqlite_code = ?fields.sqlite_code,
        extended_code = ?fields.extended_code,
        busy = fields.busy,
        detail = %fields.detail,
        "plugin registry operation failed"
    );
}

fn looks_like_path(token: &str) -> bool {
    if token.contains(PATH_SEPARATORS) {
        return true;
    }
    let trimmed = token.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
    let mut chars = trimmed.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some(first), Some(DRIVE_SEPARATOR)) if first.is_ascii_alphabetic()
    )
}

fn redact_paths(text: &str) -> String {
    text.split_whitespace()
        .map(|token| {
            if looks_like_path(token) {
                REDACTED_PATH
            } else {
                token
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::ffi;

    fn busy_error(message: &str) -> rusqlite::Error {
        rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_BUSY), Some(message.to_owned()))
    }

    #[test]
    fn busy_failure_reports_sqlite_codes() {
        let fields = registry_error_fields(&busy_error("database is locked"));
        assert_eq!(fields.sqlite_code, Some(ffi::SQLITE_BUSY));
        assert_eq!(fields.extended_code, Some(ffi::SQLITE_BUSY));
        assert!(fields.busy);
        assert_eq!(fields.detail, "database is locked");
    }

    #[test]
    fn detail_redacts_windows_and_posix_paths() {
        let fields = registry_error_fields(&busy_error(
            "unable to open C:\\Users\\alice\\user.db or /home/bob/user.db (D:x)",
        ));
        assert!(!fields.detail.contains("C:\\"));
        assert!(!fields.detail.contains("alice"));
        assert!(!fields.detail.contains("/home"));
        assert!(!fields.detail.contains("D:x"));
        assert!(fields.detail.contains(REDACTED_PATH));
        assert!(fields.detail.starts_with("unable to open"));
    }

    #[test]
    fn non_sqlite_failure_has_no_codes() {
        let fields = registry_error_fields(&rusqlite::Error::QueryReturnedNoRows);
        assert_eq!(fields.sqlite_code, None);
        assert_eq!(fields.extended_code, None);
        assert!(!fields.busy);
    }

    #[test]
    fn locked_counts_as_busy() {
        let error = rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_LOCKED), None);
        assert!(registry_error_fields(&error).busy);
    }
}
