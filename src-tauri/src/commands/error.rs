//! 跨进程 IPC 错误与命令返回模板。
//!
//! 对应 `docs/工程化落地标准.md` §2.3：
//! - Tauri command **必须**返回 `Result<T, SerializableError>`；
//! - `SerializableError` **必须**至少含 `code / message / retryable` 三字段；
//! - 禁止 `anyhow::Error.to_string()` 直接返回。
//!
//! 本文件是 P1-1 落位的宿主侧模板：
//! - [`SerializableError`] 为跨进程错误的唯一序列化形状（camelCase，便于前端消费）。
//! - [`CommandResult`] 是所有新 `#[tauri::command]` 的推荐返回别名。
//! - 实现了 `From<&str>` / `From<String>` / `From<std::io::Error>` 等常见来源的快速映射，
//!   避免在 command body 里写 `format!` + `.to_string()` 破规。
//!
//! # Code 命名约定
//!
//! `code` 为稳定、可被前端路由的机读标识。约定：
//!
//! - 形如 `UPPER_SNAKE_CASE`，前缀表示域：`AUTH_*` / `UI_PREF_*` / `AGENT_*` / `STORAGE_*` ...。
//! - 同一失败因在宿主 / 前端 / 事件三侧必须写同一字符串；新增必须先登记到
//!   `docs/events.md` 或切片清单（P1-5 类型真相源落地后由单边定义 + 生成）。
//! - 保留前缀：
//!     - `INTERNAL_*`：预期只应出现在开发期的兜底分支。
//!     - `VALIDATION_*`：入参校验未通过。
//!     - `UNAUTHORIZED` / `FORBIDDEN`：权限。
//!     - `UNAVAILABLE`：依赖（如 sidecar、keyring、磁盘）暂不可用，通常 `retryable = true`。
//!
//! # 新 command 模板
//!
//! ```ignore
//! use crate::commands::error::{CommandResult, SerializableError};
//!
//! #[tauri::command]
//! pub async fn ui_pref_get(
//!     state: tauri::State<'_, crate::state::AppState>,
//!     key: String,
//! ) -> CommandResult<Option<String>> {
//!     let conn = open_db(&state.user_root)
//!         .map_err(|e| SerializableError::internal("UI_PREF_DB_OPEN_FAILED", e))?;
//!     // ...
//!     Ok(value)
//! }
//! ```
//!
//! 迁移存量命令时，优先保留旧命令名作为 `#[deprecated]` 薄封装，避免一次性改炸前端调用点。

use serde::Serialize;
use specta::Type;

/// 跨进程错误的唯一序列化形状。
///
/// 字段语义：
/// - `code`：稳定机读标识，见本模块顶部 "Code 命名约定"。
/// - `message`：给**人**看的描述；不得携带长期凭据 / Token / 用户邮箱明文
///   （见 `工程化落地标准.md` §6.1）。
/// - `retryable`：前端是否可以"原地重试"；由宿主侧基于错误来源判断，不由前端猜测。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SerializableError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Box<SerializableErrorDetails>>,
}

#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SerializableErrorDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub projected_bytes: Option<u64>,
    /// 与当前操作冲突、需要显式停用的插件 ID。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicting_plugin_ids: Option<Vec<String>>,
    /// 正在运行、导致归档 / 彻底删除被拒的对话 id（`ARCHIVE_THREAD_RUNNING`，0.4.7）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_thread_ids: Option<Vec<String>>,
    /// 目录里 `.sd` 记的别的项目 uuid（`WORKSPACE_RELOCATE_MARKER_MISMATCH`，0.4.7）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_uuid: Option<String>,
    /// 上面那个 uuid 在本账号库里的项目名；不在库里就不给。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker_workspace_name: Option<String>,
    /// 已登记这个目录的别的项目（`WORKSPACE_RELOCATE_PATH_CLAIMED`，0.4.7）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_uuids: Option<Vec<String>>,
    /// 别人已给出的处理结论 `{result, by_user_uuid?, by_name?, at?, reason?}`，UB 原样
    /// （`NOTICE_CONFLICT`，Q-314）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<serde_json::Value>,
}

impl SerializableError {
    /// 构造一个非可重试错误；最常用。
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: false,
            details: None,
        }
    }

    /// 构造一个可重试错误（如 sidecar 未就绪、磁盘临时 IO 失败）。
    pub fn retryable(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: true,
            details: None,
        }
    }

    pub fn with_details(mut self, details: SerializableErrorDetails) -> Self {
        self.details = Some(Box::new(details));
        self
    }

    /// 从 "内部错误"（通常由 `thiserror` / `anyhow` / `std::io::Error` 等来源）构造。
    /// `code` 仍应由调用者给出稳定标识；`message` 取 `Display`。
    pub fn internal<E: std::fmt::Display>(code: impl Into<String>, err: E) -> Self {
        Self::new(code, err.to_string())
    }

    /// 入参校验失败。
    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_FAILED", message)
    }

    /// 依赖暂不可用，前端可安全重试。
    pub fn unavailable(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::retryable(code, message)
    }
}

impl std::fmt::Display for SerializableError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for SerializableError {}

/// 方便从 `&str` / `String` 映射为 `INTERNAL` 错误；**仅为迁移期便利**。
/// 新代码应显式给出 `code`，不应依赖此默认映射。
impl From<String> for SerializableError {
    fn from(message: String) -> Self {
        Self::new("INTERNAL_UNKNOWN", message)
    }
}

impl From<&str> for SerializableError {
    fn from(message: &str) -> Self {
        Self::new("INTERNAL_UNKNOWN", message.to_string())
    }
}

impl From<std::io::Error> for SerializableError {
    fn from(err: std::io::Error) -> Self {
        Self::new("INTERNAL_IO", err.to_string())
    }
}

impl From<serde_json::Error> for SerializableError {
    fn from(err: serde_json::Error) -> Self {
        Self::new("INTERNAL_SERDE_JSON", err.to_string())
    }
}

/// 所有新 `#[tauri::command]` 应使用的返回类型别名。
pub type CommandResult<T> = std::result::Result<T, SerializableError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_to_camel_case_with_required_fields() {
        let err = SerializableError::retryable("UI_PREF_DB_OPEN_FAILED", "disk busy");
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "UI_PREF_DB_OPEN_FAILED");
        assert_eq!(json["message"], "disk busy");
        assert_eq!(json["retryable"], true);
    }

    #[test]
    fn boxed_details_preserve_the_ipc_shape() {
        let err = SerializableError::new("QUOTA_EXCEEDED", "quota exceeded").with_details(
            SerializableErrorDetails {
                key: Some("storage".into()),
                actual_bytes: Some(11),
                limit_bytes: Some(10),
                used_bytes: None,
                projected_bytes: None,
                conflicting_plugin_ids: None,
                running_thread_ids: None,
                marker_uuid: None,
                marker_workspace_name: None,
                conflict_uuids: None,
                resolution: None,
            },
        );
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["details"]["key"], "storage");
        assert_eq!(json["details"]["actualBytes"], 11);
        assert_eq!(json["details"]["limitBytes"], 10);
    }

    #[test]
    fn validation_helper_uses_fixed_code() {
        let err = SerializableError::validation("missing field `key`");
        assert_eq!(err.code, "VALIDATION_FAILED");
        assert!(!err.retryable);
    }

    #[test]
    fn from_string_is_marked_as_internal() {
        let err: SerializableError = String::from("oops").into();
        assert_eq!(err.code, "INTERNAL_UNKNOWN");
    }
}
