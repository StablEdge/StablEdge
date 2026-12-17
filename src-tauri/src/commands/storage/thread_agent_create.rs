//! 新建一条用户可见的对话行（`conversation(action="create")` 用）。
//!
//! 与 `thread_create` 命令共用同一套 `thread` 行写法（`thread_db::upsert_thread` + 空正文 +
//! 项目绑定），避免出现第二份「新对话长什么样」的知识。单独成文件是因为 `thread_db.rs`
//! 已到 500 行硬上限：新代码不再往里加。

use rusqlite::Connection;

use super::thread_db;
use super::types::{default_cache_epoch, ThreadInfo};

/// 写 `thread` 行 + 空正文 + 项目绑定。`mode_signature` 记 canonical 模式签名
/// （如 `agent:lite`），重启后前端按它恢复档位。隐藏线程不走这里。
pub(crate) fn create_thread_row(
    conn: &Connection,
    id: &str,
    title: &str,
    workspace_uuid: Option<&str>,
    mode_signature: Option<&str>,
) -> rusqlite::Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    thread_db::upsert_thread(
        conn,
        &ThreadInfo {
            id: id.to_owned(),
            title: title.to_owned(),
            created_at: now,
            updated_at: now,
            is_pinned: false,
            msg_count: 0,
            token_count: 0,
            summary: None,
            workspace_uuid: workspace_uuid.map(str::to_owned),
            cache_epoch: default_cache_epoch(),
            history_trim_fingerprint: String::new(),
            structure_fingerprint: String::new(),
            scope_fingerprint: String::new(),
            model_config_fingerprint: String::new(),
            cache_boundary_pending: None,
            usage_segment_id: None,
            mode_signature: mode_signature.map(str::to_owned),
            forked_from: None,
            archived_at: None,
        },
    )?;
    thread_db::save_messages(conn, id, "[]", 0)?;
    match workspace_uuid {
        Some(uuid) => thread_db::bind_workspace(conn, uuid, id),
        None => Ok(()),
    }
}

/// 对话自己记住的模型在 `meta_json` 里的键；渠道对话 `!model` 与 Agent 新建的对话共用。
pub(super) const META_MODEL_KEY: &str = "model_key";

/// 让对话记住一个模型（只写 `meta_json` 的 [`META_MODEL_KEY`]，其余键保留）。
pub(crate) fn set_thread_model_key(
    conn: &Connection,
    id: &str,
    model_key: &str,
) -> rusqlite::Result<()> {
    thread_db::modify_thread_meta(conn, id, |meta| {
        meta.insert(
            META_MODEL_KEY.to_owned(),
            serde_json::Value::String(model_key.to_owned()),
        );
    })
}

/// 对话记住的模型；没记过（或对话不存在）为 `None`。
pub(crate) fn thread_model_key(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    Ok(thread_db::thread_meta(conn, id)?
        .get(META_MODEL_KEY)
        .and_then(serde_json::Value::as_str)
        .filter(|key| !key.is_empty())
        .map(str::to_owned))
}

/// 对话自己记住的思考强度（档位 id）在 `meta_json` 里的键；Agent 新建对话时由确认卡选定。
pub(super) const META_REASONING_EFFORT: &str = "reasoning_effort";

/// 让对话记住一个思考强度（只写 `meta_json` 的 [`META_REASONING_EFFORT`]，其余键保留）。
pub(crate) fn set_thread_reasoning_effort(
    conn: &Connection,
    id: &str,
    effort: &str,
) -> rusqlite::Result<()> {
    thread_db::modify_thread_meta(conn, id, |meta| {
        meta.insert(
            META_REASONING_EFFORT.to_owned(),
            serde_json::Value::String(effort.to_owned()),
        );
    })
}

/// 对话记住的思考强度；没记过（或对话不存在）为 `None`。
pub(crate) fn thread_reasoning_effort(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<String>> {
    Ok(thread_db::thread_meta(conn, id)?
        .get(META_REASONING_EFFORT)
        .and_then(serde_json::Value::as_str)
        .filter(|effort| !effort.is_empty())
        .map(str::to_owned))
}

/// 撤掉 [`create_thread_row`] 刚建的对话（首信没投出去时用），与用户删除对话同一套清理。
pub(crate) fn discard_thread_row(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    thread_db::delete_thread(conn, id)
}
