//! 聊天错误条落库：前端错误条工厂生成的结构化报告存进 `thread_error_notice`，
//! 供 `conversation(action="status")` 原样返回（与「复制详情」逐字段一致）。
//!
//! 报告在前端已脱敏，这里不改写，只校验是 JSON 对象且不超过字节上限。改完广播
//! `thread_error_notice_changed`，同一对话开在别的窗口时据此同步。

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::thread_error_notice::{
    self, ThreadErrorNoticeRow, THREAD_ERROR_NOTICE_REPORT_MAX_BYTES,
};
use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

pub(crate) const THREAD_ERROR_NOTICE_STORAGE_UNAVAILABLE: &str =
    "THREAD_ERROR_NOTICE_STORAGE_UNAVAILABLE";
pub(crate) const THREAD_ERROR_NOTICE_INVALID: &str = "THREAD_ERROR_NOTICE_INVALID";

/// 与 `commands::agent::interrupt::REASON_APP_EXIT` 同值：应用在一轮进行中退出。
const REASON_APP_EXIT: &str = "app_exit";

/// 打开对话时发现的「上一轮跑到一半应用就退出了」，前端据此补一条错误条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct StaleTurnInterrupt {
    pub assistant_turn_id: String,
    pub reason: String,
    /// 那一轮最后一次更新的时间（Unix 毫秒）。
    pub at_ms: i64,
}

/// `thread_error_notice_changed` 事件：这条对话的错误条被写入或清掉。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ThreadErrorNoticeChangedPayload {
    pub thread_id: String,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// best-effort 广播；网关线程与测试里没有注册句柄时跳过。
fn notify_changed(thread_id: &str) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = ThreadErrorNoticeChangedPayload {
        thread_id: thread_id.to_owned(),
    };
    if let Err(error) = app.emit(
        crate::ipc::constants::events::THREAD_ERROR_NOTICE_CHANGED,
        payload,
    ) {
        tracing::warn!(%error, thread_id, "emit thread_error_notice_changed failed");
    }
}

/// 报告必须是 JSON 对象且不超过上限；原文不改写，status 才能原样返回。
pub(crate) fn validate_report(report_json: &str) -> CommandResult<()> {
    if report_json.len() > THREAD_ERROR_NOTICE_REPORT_MAX_BYTES {
        return Err(SerializableError::new(
            THREAD_ERROR_NOTICE_INVALID,
            format!(
                "error report is {} bytes, limit {THREAD_ERROR_NOTICE_REPORT_MAX_BYTES}",
                report_json.len()
            ),
        ));
    }
    match serde_json::from_str::<serde_json::Value>(report_json) {
        Ok(serde_json::Value::Object(_)) => Ok(()),
        _ => Err(SerializableError::new(
            THREAD_ERROR_NOTICE_INVALID,
            "error report must be a JSON object",
        )),
    }
}

async fn with_db<T: Send + 'static>(
    state: &AppState,
    run: impl FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
) -> CommandResult<T> {
    let user_root = state.account_scope_snapshot().user_root;
    let storage_error = |error: rusqlite::Error| {
        SerializableError::internal(THREAD_ERROR_NOTICE_STORAGE_UNAVAILABLE, error)
    };
    crate::runtime::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&user_root).map_err(storage_error)?;
        run(&conn).map_err(storage_error)
    })
    .await
    .map_err(|error| SerializableError::internal(THREAD_ERROR_NOTICE_STORAGE_UNAVAILABLE, error))?
}

/// 写入（覆盖）这条对话当前的错误条。对话还没落库时什么都不写，返回 false。
#[tauri::command]
#[specta::specta]
pub async fn thread_error_notice_report(
    state: State<'_, AppState>,
    thread_id: String,
    stream_id: String,
    code: String,
    report_json: String,
    created_at_ms: i64,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    const OP: &str = "thread_error_notice_report";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    validate_report(&report_json)?;
    let row = ThreadErrorNoticeRow {
        thread_id: thread_id.clone(),
        stream_id,
        code,
        report_json,
        created_at_ms,
        updated_at_ms: now_ms(),
    };
    let written = with_db(&state, move |conn| thread_error_notice::upsert(conn, &row)).await?;
    if written {
        notify_changed(&thread_id);
    }
    Ok(written)
}

/// 错误条被关闭或被新一轮覆盖前清掉；返回是否删到。
#[tauri::command]
#[specta::specta]
pub async fn thread_error_notice_clear(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    const OP: &str = "thread_error_notice_clear";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let target = thread_id.clone();
    let cleared = with_db(&state, move |conn| {
        thread_error_notice::clear(conn, &target)
    })
    .await?;
    if cleared {
        notify_changed(&thread_id);
    }
    Ok(cleared)
}

/// 打开对话时调用：这条对话没有在途流、中断记录却仍是 `running`，说明上一轮跑到一半
/// 应用就退出了。把那一行改记为 `app_exit` 中断并返回，只返回一次；其余情况返回 None。
#[tauri::command]
#[specta::specta]
pub async fn thread_turn_interrupt_settle_stale(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<StaleTurnInterrupt>> {
    const OP: &str = "thread_turn_interrupt_settle_stale";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let streaming = state
        .stream_abort
        .read()
        .await
        .active_streams()
        .iter()
        .any(|stream| stream.thread_id == thread_id);
    if streaming {
        return Ok(None);
    }
    let settled = with_db(&state, move |conn| {
        crate::storage::db::turn_interrupt::settle_stale_running(conn, &thread_id, REASON_APP_EXIT)
    })
    .await?;
    Ok(settled.map(|turn| StaleTurnInterrupt {
        assistant_turn_id: turn.assistant_turn_id,
        reason: turn.record.reason,
        at_ms: turn.record.at_ms,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_json_objects_only() {
        assert!(validate_report(r#"{"code":"X","known":false}"#).is_ok());
        for bad in ["[]", "\"text\"", "not json", "null"] {
            let error = validate_report(bad).unwrap_err();
            assert_eq!(error.code, THREAD_ERROR_NOTICE_INVALID, "{bad}");
        }
    }

    #[test]
    fn rejects_oversized_reports() {
        let message = "x".repeat(THREAD_ERROR_NOTICE_REPORT_MAX_BYTES);
        let report = format!(r#"{{"message":"{message}"}}"#);
        let error = validate_report(&report).unwrap_err();
        assert_eq!(error.code, THREAD_ERROR_NOTICE_INVALID);
    }
}
