//! `new_thread` 去处：认领时在原对话当前所在的项目（全局对话则为全局）下新建一条可见对话，
//! 与 `conversation(action="create")` 写同一套 `thread` 行（[`create_thread_row`]）。标题为
//! `<定时标题> · <本机日期>`，沿用原对话记住的模型与思考强度（认领窗口开跑前按它切换）。
//!
//! 必须在事务外调用：`save_messages` 自己开事务，外面再包一层会报
//! "cannot start a transaction within a transaction"（同 `peer::create`）。

use chrono::DateTime;
use rusqlite::Connection;

use super::store_run::RunRow;
use super::tz;
use crate::commands::storage::{
    create_thread_row, discard_thread_row, set_thread_model_key, set_thread_reasoning_effort,
    thread_model_key, thread_reasoning_effort,
};
use crate::peer::create::{MODE_SIGNATURE_LITE, THREAD_ID_PREFIX};
use crate::peer::types::ConversationCreatedPayload;

/// 标题里定时标题与日期之间的分隔。
const TITLE_SEPARATOR: &str = " · ";
/// 标题里的日期格式（按本机时区取到点时刻的日期）。
const TITLE_DATE_FORMAT: &str = "%Y-%m-%d";

/// 新对话标题：`<title> · YYYY-MM-DD`；到点时刻无法换算时只用定时标题。
pub(crate) fn thread_title(title: &str, due_at: i64) -> String {
    let local = tz::stored(&tz::local_timezone_name());
    match DateTime::from_timestamp_millis(due_at) {
        Some(at) => format!(
            "{title}{TITLE_SEPARATOR}{}",
            at.with_timezone(&local).format(TITLE_DATE_FORMAT)
        ),
        None => title.to_owned(),
    }
}

/// 新建执行对话，返回给前端的 `conversation_created` 载荷。模型 / 思考强度读写失败不影响
/// 投递（认领窗口回落到自己的选择），只记 warn；建行失败时撤掉半成品再返回错误。
pub(crate) fn create_exec_thread(
    conn: &Connection,
    run: &RunRow,
    workspace_uuid: Option<&str>,
) -> rusqlite::Result<ConversationCreatedPayload> {
    let thread_id = format!("{THREAD_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let title = thread_title(&run.title_snapshot, run.due_at);
    if let Err(error) = create_thread_row(
        conn,
        &thread_id,
        &title,
        workspace_uuid,
        Some(MODE_SIGNATURE_LITE),
    ) {
        discard(conn, &thread_id);
        return Err(error);
    }
    let source = run.source_thread_id.as_str();
    let model_key = remembered(thread_model_key(conn, source), source);
    let reasoning_effort = remembered(thread_reasoning_effort(conn, source), source);
    if let Some(key) = model_key.as_deref() {
        warn_on_error(set_thread_model_key(conn, &thread_id, key), &thread_id);
    }
    if let Some(effort) = reasoning_effort.as_deref() {
        warn_on_error(
            set_thread_reasoning_effort(conn, &thread_id, effort),
            &thread_id,
        );
    }
    Ok(ConversationCreatedPayload {
        thread_id,
        from_thread_id: run.source_thread_id.clone(),
        workspace_uuid: workspace_uuid.map(str::to_owned),
        title,
        model_key,
        reasoning_effort,
    })
}

/// 撤掉刚建的执行对话（认领在建行后失效时用）。
pub(crate) fn discard(conn: &Connection, thread_id: &str) {
    if let Err(error) = discard_thread_row(conn, thread_id) {
        tracing::warn!(%error, thread_id, "thread_schedule.discard_exec_thread_failed");
    }
}

fn remembered(value: rusqlite::Result<Option<String>>, thread_id: &str) -> Option<String> {
    value.unwrap_or_else(|error| {
        tracing::warn!(%error, thread_id, "thread_schedule.read_thread_model_failed");
        None
    })
}

fn warn_on_error(result: rusqlite::Result<()>, thread_id: &str) {
    if let Err(error) = result {
        tracing::warn!(%error, thread_id, "thread_schedule.remember_thread_model_failed");
    }
}
