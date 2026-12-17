//! 问题表的宿主核心：列表、待回答汇总、回答、批量回答、作废，以及写操作共用的「账号写锁 + 与对话删除
//! 串行 + 广播」。图形版命令（[`super::thread_question`]，只在 GUI 宿主编译）和终端桥
//! （`tui_bridge::manage::issues::questions`）共用；投递一侧（add / claim / settle / card_settled）按窗口
//! 归属，只在图形版命令里。规则在 [`crate::thread_question::service`]。

use rusqlite::Connection;
use serde::Deserialize;

use crate::commands::core_host::CoreHost;
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AccountScopeToken;
use crate::thread_question::codes::QUESTION_STORE_FAILED;
use crate::thread_question::service;
use crate::thread_question::types::{
    Applied, BatchAnswerItem, BatchAnswerResult, QuestionError, ThreadQuestion, ThreadQuestionList,
    ThreadQuestionPendingAll,
};

/// 账号写锁里记的操作名（沿用图形版命令名）。
pub(crate) mod ops {
    pub const ANSWER: &str = "thread_question_answer";
    pub const ANSWER_BATCH: &str = "thread_question_answer_batch";
    pub const VOID: &str = "thread_question_void";
}

/// 回答或改答一个问题。`base_revision` 是读到时的版本，不一致返回 `QUESTION_STATE_CONFLICT`。
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct QuestionAnswerInput {
    pub id: String,
    pub answer_text: String,
    #[serde(default)]
    pub answer_option: Option<String>,
    pub base_revision: i64,
}

/// 作废一个未送达的问题；`reason` 必填。
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct QuestionVoidInput {
    pub id: String,
    pub reason: String,
    pub base_revision: i64,
}

/// 只有存储失败可以重试；规则类错误原样带码返回。
pub(crate) fn command_err(error: QuestionError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

/// 在阻塞线程池里开用户库执行一次。
pub(crate) async fn with_db<H: CoreHost, T: Send + 'static>(
    host: &H,
    run: impl FnOnce(&Connection) -> Result<T, QuestionError> + Send + 'static,
) -> CommandResult<T> {
    let user_root = host.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&user_root).map_err(|error| {
            SerializableError::retryable(QUESTION_STORE_FAILED, error.to_string())
        })?;
        run(&conn).map_err(command_err)
    })
    .await
    .map_err(|error| SerializableError::retryable(QUESTION_STORE_FAILED, error.to_string()))?
}

/// 写操作共用：校验账号作用域、与对话删除串行、执行并广播。
pub(crate) async fn write<H: CoreHost, T: Send + 'static>(
    host: &H,
    scope_token: &AccountScopeToken,
    operation: &'static str,
    run: impl FnOnce(&Connection) -> Result<Applied<T>, QuestionError> + Send + 'static,
) -> CommandResult<T> {
    let _scope_guard = host.write_guard(scope_token, operation).await?;
    let _index_guard = host.conversations_lock().lock().await;
    let applied = with_db(host, run).await?;
    service::notify(&applied.changed, &applied.inbox);
    Ok(applied.value)
}

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 主对话的问题，按编号升序；不传 `status` 返回全部。
pub(crate) async fn list<H: CoreHost>(
    host: &H,
    master_thread_id: String,
    status: Option<String>,
) -> CommandResult<ThreadQuestionList> {
    with_db(host, move |conn| {
        service::list(conn, &master_thread_id, status.as_deref())
    })
    .await
}

/// 所有主对话里待回答的问题，等得最久的在前。只读。
pub(crate) async fn pending_all<H: CoreHost>(host: &H) -> CommandResult<ThreadQuestionPendingAll> {
    with_db(host, crate::thread_question::pending::pending_all).await
}

/// 回答或改答；成功后提醒回答目标对话。
pub(crate) async fn answer<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    input: QuestionAnswerInput,
) -> CommandResult<ThreadQuestion> {
    let answered = write(host, token, ops::ANSWER, move |conn| {
        service::answer(
            conn,
            &input.id,
            &input.answer_text,
            input.answer_option.as_deref(),
            input.base_revision,
            now_ms(),
        )
    })
    .await?;
    service::after_answer(&answered);
    Ok(answered)
}

/// 一次回答多个问题（部分成功）；每个回答目标对话只提醒一次。
pub(crate) async fn answer_batch<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    items: Vec<BatchAnswerItem>,
) -> CommandResult<BatchAnswerResult> {
    let applied = write(host, token, ops::ANSWER_BATCH, move |conn| {
        service::answer_batch(conn, &items, now_ms())
    })
    .await?;
    for question in &applied.held {
        service::after_answer(question);
    }
    Ok(applied.result)
}

/// 用户作废一个未送达的问题。
pub(crate) async fn void<H: CoreHost>(
    host: &H,
    token: &AccountScopeToken,
    input: QuestionVoidInput,
) -> CommandResult<ThreadQuestion> {
    write(host, token, ops::VOID, move |conn| {
        service::void(
            conn,
            &input.id,
            &input.reason,
            input.base_revision,
            now_ms(),
        )
    })
    .await
}

#[cfg(test)]
#[path = "thread_question_core_tests.rs"]
mod tests;
