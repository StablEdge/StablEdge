//! 任务新开执行对话：手动新建、改派给 Agent、接入 Agent 待办共用。
//!
//! - 项目必须是本账号登记过的。`workspace_thread` 对 `workspace` 有外键（bundled SQLite 默认开外键），
//!   以前传了没登记的 uuid 会在绑定项目时失败、留下一条半截的对话行；现在建行前先核，报
//!   `ISSUE_INVALID_INPUT`，不留对话。核过的项目同时写在对话行与项目绑定表上（侧栏按后者列对话）。
//! - 选的模型只做形状校验（是否可用由 sidecar 按 DAB 清单判断，宿主拿不到那份清单），记在对话
//!   自己的 `meta.model_key` 上；认领首条投递时随 `IssueDeliveryClaim.threadModelKey` 带给前端，
//!   与 `peer::create` 同一套。没选模型时保持原样：首轮用认领窗口的默认模型。

use std::path::Path;

use rusqlite::Connection;

use crate::commands::storage::{create_thread_row, discard_thread_row, set_thread_model_key};
use crate::issues::codes::{IssueError, ISSUE_INVALID_INPUT, ISSUE_STORE_FAILED};
use crate::peer::types::MODEL_KEY_MAX_CHARS;
use crate::storage::db::workspace_get;

/// 新开执行对话的 id 前缀与模式，与 Agent 新建对话一致。
const NEW_THREAD_PREFIX: &str = crate::peer::create::THREAD_ID_PREFIX;
const NEW_THREAD_MODE: &str = crate::peer::create::MODE_SIGNATURE_LITE;

/// 指定了模型、却没有新开对话（交给已有对话、改回自己、派给同事）时的拒绝文案。
const MODEL_KEY_NEW_THREAD_ONLY_MESSAGE: &str = "只有新开对话时才能指定模型";

/// 空白等同于没传。
fn given(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

/// 负责人是 Agent 且没选已有对话——只有这时宿主才新开对话。
pub(crate) fn opens_thread(agent: bool, assignee_thread_id: Option<&str>) -> bool {
    agent && given(assignee_thread_id).is_none()
}

/// 传了模型却不新开对话时拒绝，不静默忽略（fail closed，同 `allowExec`）。
pub(crate) fn ensure_model_for_new_thread(
    model_key: Option<&str>,
    opens_thread: bool,
) -> Result<(), IssueError> {
    if given(model_key).is_some() && !opens_thread {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            MODEL_KEY_NEW_THREAD_ONLY_MESSAGE,
        ));
    }
    Ok(())
}

fn store_failed(what: &str, error: rusqlite::Error) -> IssueError {
    IssueError::new(ISSUE_STORE_FAILED, format!("{what}：{error}"))
}

fn check_model_key(model_key: Option<&str>) -> Result<Option<&str>, IssueError> {
    match given(model_key) {
        Some(key) if key.chars().count() > MODEL_KEY_MAX_CHARS => Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("模型标识不能超过 {MODEL_KEY_MAX_CHARS} 个字符"),
        )),
        key => Ok(key),
    }
}

fn ensure_registered(conn: &Connection, workspace: &str) -> Result<(), IssueError> {
    match workspace_get(conn, workspace) {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            "选的项目不存在或已被移除，请重新选择项目",
        )),
        Err(error) => Err(store_failed("读取项目失败", error)),
    }
}

fn discard(conn: &Connection, id: &str) {
    if let Err(error) = discard_thread_row(conn, id) {
        tracing::warn!(thread_id = %id, error = %error, "discard half-created issue thread");
    }
}

/// 新开一条执行对话。`workspace` 为空建成全局对话，`model_key` 为空用窗口默认模型。
/// 校验都在建行之前；建行或记模型失败时撤掉刚建的对话。
pub(crate) fn new_thread(
    user_root: &Path,
    title: &str,
    workspace: Option<&str>,
    model_key: Option<&str>,
) -> Result<String, IssueError> {
    let conn = crate::storage::db::open_user_db(user_root)
        .map_err(|e| IssueError::new(ISSUE_STORE_FAILED, format!("打开对话库失败：{e}")))?;
    create_in(&conn, title, workspace, model_key)
}

fn create_in(
    conn: &Connection,
    title: &str,
    workspace: Option<&str>,
    model_key: Option<&str>,
) -> Result<String, IssueError> {
    let model_key = check_model_key(model_key)?;
    let workspace = given(workspace);
    if let Some(uuid) = workspace {
        ensure_registered(conn, uuid)?;
    }
    let id = format!("{NEW_THREAD_PREFIX}{}", uuid::Uuid::new_v4().simple());
    if let Err(error) = create_thread_row(conn, &id, title, workspace, Some(NEW_THREAD_MODE)) {
        discard(conn, &id);
        return Err(store_failed("新建对话失败", error));
    }
    if let Some(key) = model_key {
        if let Err(error) = set_thread_model_key(conn, &id, key) {
            discard(conn, &id);
            return Err(store_failed("记录对话模型失败", error));
        }
    }
    Ok(id)
}

#[cfg(test)]
#[path = "issue_new_thread_tests.rs"]
mod tests;
