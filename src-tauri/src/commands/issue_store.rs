//! 任务（issue）的宿主命令，数据在每用户的 `issues.db`（见 [`crate::issues`]）。
//! 这里只做薄入口：账号写锁、阻塞线程池、事件广播；业务都在 `issues` 模块里。
//! 投递三条命令在 [`super::issue_delivery`]。

use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::commands::scope_guard::account_write_guard;
use crate::issues::codes::{IssueError, ISSUE_STORE_FAILED};
use crate::issues::model::IssueRecord;
use crate::issues::{events, recovery, service, store};
use crate::state::{AccountScopeToken, AppState};
use rusqlite::Connection;
use std::path::PathBuf;

// Tauri command 只在 GUI 宿主编译；`with_store` / `write` / `announce` 纯终端的同事任务也用。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;
/// 新建、验收的主体：图形版命令与确认卡宿主执行共用。
pub(crate) mod host;

pub(super) async fn with_store<T, F>(user_root: PathBuf, f: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection, &std::path::Path) -> Result<T, IssueError> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let mut conn = service::open(&user_root)
            .map_err(|message| SerializableError::retryable(ISSUE_STORE_FAILED, message))?;
        f(&mut conn, &user_root).map_err(|error| {
            let key = error.key.clone();
            let base = SerializableError::new(error.code, error.message);
            match key {
                Some(key) => base.with_details(SerializableErrorDetails {
                    key: Some(key),
                    ..Default::default()
                }),
                None => base,
            }
        })
    })
    .await
    .map_err(|error| SerializableError::retryable(ISSUE_STORE_FAILED, error.to_string()))?
}

/// 写完一个任务后广播变更，并提醒它的执行 / 验收会话去认领投递。
pub(super) fn announce(record: &IssueRecord) {
    events::changed(&record.id);
    for thread in record
        .assignee_thread_id
        .iter()
        .chain(record.reviewer_thread_id.iter())
    {
        events::delivery(thread);
    }
}

pub(super) async fn write<F>(
    state: &AppState,
    token: &AccountScopeToken,
    operation: &'static str,
    f: F,
) -> CommandResult<IssueRecord>
where
    F: FnOnce(&mut Connection, &std::path::Path) -> Result<IssueRecord, IssueError>
        + Send
        + 'static,
{
    let _guard = account_write_guard(state, token, operation).await?;
    let record = with_store(state.user_root(), f).await?;
    announce(&record);
    Ok(record)
}

/// 对话删除后的收尾：任务保留，关联标为已删除。尽力而为，失败只记日志。
pub(crate) async fn on_thread_deleted(user_root: PathBuf, thread_id: String) {
    if !user_root
        .join(crate::issues::constants::ISSUES_DB_FILE)
        .exists()
    {
        return;
    }
    let result = with_store(user_root, move |conn, _| {
        recovery::on_thread_deleted(conn, &thread_id, store::now_ms())
    })
    .await;
    match result {
        Ok(ids) => events::changed_many(&ids),
        Err(error) => tracing::warn!("issues: 对话删除收尾失败：{}", error.message),
    }
}
