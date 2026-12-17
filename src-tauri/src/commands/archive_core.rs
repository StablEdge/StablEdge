//! 项目与对话归档（0.4.7）的共用部分（不挂 gui）：错误码、事件载荷、命令返回值与前置校验。
//!
//! 主体在 `commands::workspace_core::manage::set_archived` 与
//! `commands::storage::thread_archive_core`（图形版命令与终端桥共用）；specta 类型注册留在
//! `commands::archive`（只在 codegen 下编）。错误码登记见 `docs/error-codes.md` §62，事件见 `docs/events.md`。

use serde::Serialize;

use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};

pub mod codes {
    /// 有对话正在运行，拒绝归档 / 彻底删除；`details.runningThreadIds` 列出这些对话。
    pub const ARCHIVE_THREAD_RUNNING: &str = "ARCHIVE_THREAD_RUNNING";
    /// `thread_purge` 的目标对话没有归档。
    pub const THREAD_NOT_ARCHIVED: &str = "THREAD_NOT_ARCHIVED";
    /// 项目 uuid 或对话 id 不存在（`thread_set_archived` 批量时跳过，不报这个错）。
    pub const ARCHIVE_TARGET_NOT_FOUND: &str = "ARCHIVE_TARGET_NOT_FOUND";
}

/// `workspace_archive_changed` 的载荷：项目归档状态实际变化时广播到所有窗口。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct WorkspaceArchiveChangedPayload {
    pub uuid: String,
    /// 归档时间（RFC3339）；`None` = 已恢复。
    pub archived_at: Option<String>,
}

/// `thread_archive_changed` 的变化种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ThreadArchiveChangeKind {
    Archived,
    Restored,
    Purged,
}

/// `thread_archive_changed` 的载荷：`thread_set_archived` 有实际改动、`thread_purge` 成功时广播。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ThreadArchiveChangedPayload {
    pub thread_ids: Vec<String>,
    pub kind: ThreadArchiveChangeKind,
    /// 归档时写入的时间（毫秒）；恢复与彻底删除时为 `None`。
    pub archived_at: Option<i64>,
}

/// `thread_set_archived` 的返回值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ThreadArchiveResult {
    /// 这次实际改了状态的 id；已是目标状态的、不存在的、隐藏线程都不在里面。
    pub changed: Vec<String>,
    /// `archived = true` 时为本次写入的时间（毫秒），否则为 `None`。
    pub archived_at: Option<i64>,
}

pub(crate) fn running_err(running: Vec<String>) -> SerializableError {
    let message = format!("{} 个对话正在运行", running.len());
    SerializableError::new(codes::ARCHIVE_THREAD_RUNNING, message).with_details(
        SerializableErrorDetails {
            running_thread_ids: Some(running),
            ..Default::default()
        },
    )
}

pub(crate) fn not_found_err(target: &str) -> SerializableError {
    SerializableError::new(
        codes::ARCHIVE_TARGET_NOT_FOUND,
        format!("not found: {target}"),
    )
}

/// 有运行中的对话就整批拒绝。
pub(crate) fn reject_if_running(running: Vec<String>) -> CommandResult<()> {
    if running.is_empty() {
        Ok(())
    } else {
        Err(running_err(running))
    }
}

/// `thread_purge` 的前置校验，顺序固定：不存在 → 未归档 → 正在运行。
///
/// `archived_at` 取自 `thread_archived_at`：外层 `None` = 对话不存在，内层 `None` = 未归档。
pub(crate) fn purge_precheck(
    id: &str,
    archived_at: Option<Option<i64>>,
    running: bool,
) -> CommandResult<()> {
    match archived_at {
        None => Err(not_found_err(id)),
        Some(None) => Err(SerializableError::new(
            codes::THREAD_NOT_ARCHIVED,
            format!("thread not archived: {id}"),
        )),
        Some(Some(_)) if running => Err(running_err(vec![id.to_owned()])),
        Some(Some(_)) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn running_error_carries_ids_in_camel_case_details() {
        let err = reject_if_running(vec!["a".into(), "b".into()]).unwrap_err();
        assert_eq!(err.code, codes::ARCHIVE_THREAD_RUNNING);
        assert!(!err.retryable);
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(
            json["details"]["runningThreadIds"],
            serde_json::json!(["a", "b"])
        );
    }

    #[test]
    fn nothing_running_passes() {
        assert!(reject_if_running(Vec::new()).is_ok());
    }

    #[test]
    fn purge_checks_missing_then_unarchived_then_running() {
        let code = |r: CommandResult<()>| r.unwrap_err().code;
        assert_eq!(
            code(purge_precheck("t", None, true)),
            codes::ARCHIVE_TARGET_NOT_FOUND
        );
        assert_eq!(
            code(purge_precheck("t", Some(None), true)),
            codes::THREAD_NOT_ARCHIVED
        );
        assert_eq!(
            code(purge_precheck("t", Some(Some(1)), true)),
            codes::ARCHIVE_THREAD_RUNNING
        );
        assert!(purge_precheck("t", Some(Some(1)), false).is_ok());
    }

    #[test]
    fn payloads_serialize_with_snake_case_fields_and_kind() {
        let payload = ThreadArchiveChangedPayload {
            thread_ids: vec!["t".into()],
            kind: ThreadArchiveChangeKind::Purged,
            archived_at: None,
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["kind"], "purged");
        assert_eq!(json["thread_ids"], serde_json::json!(["t"]));
        assert!(json["archived_at"].is_null());
        let ws = WorkspaceArchiveChangedPayload {
            uuid: "u".into(),
            archived_at: Some("2025-11-25T00:00:00Z".into()),
        };
        let json = serde_json::to_value(&ws).unwrap();
        assert_eq!(json["archived_at"], "2025-11-25T00:00:00Z");
        let result = ThreadArchiveResult {
            changed: Vec::new(),
            archived_at: Some(5),
        };
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            serde_json::json!({ "changed": [], "archived_at": 5 })
        );
    }
}
