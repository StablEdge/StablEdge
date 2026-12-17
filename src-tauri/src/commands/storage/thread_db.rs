//! `thread_*` SQLite 持久化 helper。
//!
//! IPC wire shape 仍由 [`super::types::ThreadInfo`] 定义；本模块只负责把旧
//! `conversations/*.json` 真源导入 `user.db`，并在导入后以 DB 为唯一真源。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::index::read_index;
use super::types::{default_cache_epoch, ThreadForkOrigin, ThreadInfo};

#[path = "thread_db/write.rs"]
mod write;
pub(super) use write::{
    modify_thread_meta, patch_error, patch_messages_retrying, rewrite_messages_in_place,
    save_messages, save_messages_retrying, update_thread_retrying, PatchOutcome,
};
/// 仅测试使用：`thread_db/tests.rs`（经 `super::*`）与 `thread_db_locked_tests.rs`
/// （经 `thread_db::save_messages_if_revision`）。
#[cfg(test)]
pub(super) use write::{patch_messages_if_revision, save_messages_if_revision};
#[path = "thread_db/delete.rs"]
mod delete;
pub(super) use delete::{delete_thread, delete_thread_rows, mark_hidden_child};
#[path = "thread_db/row.rs"]
mod row;
pub(super) use row::row_to_thread;
use row::{get_i64_flexible, THREAD_SELECT_COLUMNS};
#[path = "thread_db/archive.rs"]
mod archive;
pub(super) use archive::{set_threads_archived, thread_archived_at};

const CACHE_EPOCH_META_KEY: &str = "cache_epoch";
const HISTORY_TRIM_FINGERPRINT_META_KEY: &str = "history_trim_fingerprint";
const STRUCTURE_FINGERPRINT_META_KEY: &str = "structure_fingerprint";
const SCOPE_FINGERPRINT_META_KEY: &str = "scope_fingerprint";
const MODEL_CONFIG_FINGERPRINT_META_KEY: &str = "model_config_fingerprint";
const CACHE_BOUNDARY_PENDING_META_KEY: &str = "cache_boundary_pending";
const FORKED_FROM_META_KEY: &str = "forked_from";

/// `thread.meta_json` 的解析形态。
pub(super) type JsonMap = serde_json::Map<String, serde_json::Value>;

const RUNTIME_KEY_LEGACY_CONVERSATIONS_IMPORTED: &str = "legacy_conversations_imported_v1";

pub(super) fn ensure_legacy_imported(
    conn: &Connection,
    conversations_dir: &Path,
) -> rusqlite::Result<()> {
    let imported: Option<String> = conn
        .query_row(
            "SELECT value FROM runtime_state WHERE key = ?1",
            [RUNTIME_KEY_LEGACY_CONVERSATIONS_IMPORTED],
            |row| row.get(0),
        )
        .optional()?;
    if imported.as_deref() == Some("1") {
        return super::thread_legacy::ensure_segments_normalized(conn);
    }

    for thread in read_index(conversations_dir) {
        if get_thread(conn, &thread.id)?.is_some() {
            continue;
        }
        upsert_thread(conn, &thread)?;
        let content = legacy_messages(conversations_dir, &thread.id).unwrap_or_else(|| "[]".into());
        crate::storage::db::thread_content::write(conn, &thread.id, &content)?;
        if let Some(ref ws_uuid) = thread.workspace_uuid {
            bind_workspace(conn, ws_uuid, &thread.id)?;
        }
    }
    conn.execute(
        "INSERT OR REPLACE INTO runtime_state (key, value) VALUES (?1, '1')",
        [RUNTIME_KEY_LEGACY_CONVERSATIONS_IMPORTED],
    )?;
    super::thread_legacy::ensure_segments_normalized(conn)
}

pub(super) fn list_threads(conn: &Connection) -> rusqlite::Result<Vec<ThreadInfo>> {
    // is_hidden=1 是子代理执行过程线程（`subagent-` 前缀），不进侧栏列表；
    // 经 sub_agent 标签页按已知 id 直接 load_messages 查看。
    let mut stmt = conn.prepare(&format!(
        "SELECT {THREAD_SELECT_COLUMNS} \
         FROM thread WHERE is_hidden = 0 ORDER BY is_pinned DESC, updated_at DESC",
    ))?;
    let rows = stmt.query_map([], row_to_thread)?;
    rows.collect()
}

/// 设置线程隐藏位（v6）。独立于 `upsert_thread`：`ThreadInfo` wire shape
/// 不携带 is_hidden，避免 IPC 契约膨胀；隐藏只在创建时刻设置一次。
///
/// 保存路径对隐藏线程不碰对话索引（见 `recall::conversation_index`），所以转为隐藏时在这里
/// 清掉旧索引行。从没写过正文（`content_revision = 0`，如 `thread_create` 刚建的子代理线程）
/// 就不会有索引行，跳过，免得每建一个子代理都动一次 FTS。
pub(super) fn set_thread_hidden(conn: &Connection, id: &str, hidden: bool) -> rusqlite::Result<()> {
    let changed = conn.execute(
        "UPDATE thread SET is_hidden = ?2 WHERE id = ?1 AND is_hidden IS NOT ?2",
        params![id, hidden as i64],
    )?;
    if hidden && changed > 0 && crate::storage::db::thread_content::revision(conn, id)? > 0 {
        crate::recall::conversation::delete_thread_index(conn, id)?;
    }
    Ok(())
}

pub(crate) fn get_thread(conn: &Connection, id: &str) -> rusqlite::Result<Option<ThreadInfo>> {
    conn.query_row(
        &format!("SELECT {THREAD_SELECT_COLUMNS} FROM thread WHERE id = ?1"),
        [id],
        row_to_thread,
    )
    .optional()
}

pub(super) fn upsert_thread(conn: &Connection, thread: &ThreadInfo) -> rusqlite::Result<()> {
    // 先读 meta 再整行写回：不在事务里时自己开 IMMEDIATE，不让 cache boundary 提交插进读写之间被盖回。
    if conn.is_autocommit() {
        return crate::storage::db::busy::immediate_with_retry(conn, |tx| {
            upsert_thread(tx, thread)
        });
    }
    let mut meta = thread_meta(conn, &thread.id)?;
    meta.insert(
        CACHE_EPOCH_META_KEY.to_owned(),
        serde_json::Value::from(write::monotonic_cache_epoch(&meta, thread.cache_epoch)),
    );
    meta.insert(
        HISTORY_TRIM_FINGERPRINT_META_KEY.to_owned(),
        serde_json::Value::String(thread.history_trim_fingerprint.clone()),
    );
    meta.insert(
        STRUCTURE_FINGERPRINT_META_KEY.to_owned(),
        serde_json::Value::String(thread.structure_fingerprint.clone()),
    );
    meta.insert(
        SCOPE_FINGERPRINT_META_KEY.to_owned(),
        serde_json::Value::String(thread.scope_fingerprint.clone()),
    );
    meta.insert(
        MODEL_CONFIG_FINGERPRINT_META_KEY.to_owned(),
        serde_json::Value::String(thread.model_config_fingerprint.clone()),
    );
    match &thread.cache_boundary_pending {
        Some(value) => {
            meta.insert(
                CACHE_BOUNDARY_PENDING_META_KEY.to_owned(),
                serde_json::Value::String(value.clone()),
            );
        }
        None => {
            meta.remove(CACHE_BOUNDARY_PENDING_META_KEY);
        }
    }
    // 分叉来源只在创建时写入；`None` 不清除，避免普通更新抹掉它。
    if let Some(origin) = &thread.forked_from {
        if let Ok(value) = serde_json::to_value(origin) {
            meta.insert(FORKED_FROM_META_KEY.to_owned(), value);
        }
    }
    let meta_json = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_owned());
    conn.execute(
        "INSERT INTO thread (
            id, title, meta_json, updated_at, created_at, is_pinned, msg_count,
            token_count, summary, workspace_uuid, usage_segment_id, mode_signature
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(id) DO UPDATE SET
            title=excluded.title,
            meta_json=excluded.meta_json,
            updated_at=excluded.updated_at,
            created_at=excluded.created_at,
            is_pinned=excluded.is_pinned,
            msg_count=excluded.msg_count,
            token_count=excluded.token_count,
            summary=excluded.summary,
            workspace_uuid=thread.workspace_uuid,
            usage_segment_id=excluded.usage_segment_id,
            mode_signature=excluded.mode_signature",
        params![
            thread.id,
            thread.title,
            meta_json,
            thread.updated_at,
            thread.created_at,
            thread.is_pinned as i64,
            thread.msg_count,
            thread.token_count,
            thread.summary,
            thread.workspace_uuid,
            thread.usage_segment_id,
            thread.mode_signature,
        ],
    )?;
    Ok(())
}

#[derive(Default, Clone)]
pub(super) struct ThreadUpdatePatch {
    pub title: Option<String>,
    pub is_pinned: Option<bool>,
    pub summary: Option<String>,
    pub cache_epoch: Option<u64>,
    pub history_trim_fingerprint: Option<String>,
    pub structure_fingerprint: Option<String>,
    pub scope_fingerprint: Option<String>,
    pub model_config_fingerprint: Option<String>,
    pub cache_boundary_pending: Option<String>,
}

pub(super) fn update_thread(
    conn: &Connection,
    id: &str,
    patch: ThreadUpdatePatch,
) -> rusqlite::Result<()> {
    let Some(mut thread) = get_thread(conn, id)? else {
        return Ok(());
    };
    if let Some(new_title) = patch.title {
        thread.title = new_title;
        thread.updated_at = chrono::Utc::now().timestamp_millis();
    }
    if let Some(pinned) = patch.is_pinned {
        thread.is_pinned = pinned;
    }
    if let Some(new_summary) = patch.summary {
        thread.summary = Some(new_summary);
    }
    if let Some(new_cache_epoch) = patch.cache_epoch {
        thread.cache_epoch = new_cache_epoch.max(default_cache_epoch());
    }
    if let Some(fingerprint) = patch.history_trim_fingerprint {
        thread.history_trim_fingerprint = fingerprint;
    }
    if let Some(fingerprint) = patch.structure_fingerprint {
        thread.structure_fingerprint = fingerprint;
    }
    if let Some(fingerprint) = patch.scope_fingerprint {
        thread.scope_fingerprint = fingerprint;
    }
    if let Some(fingerprint) = patch.model_config_fingerprint {
        thread.model_config_fingerprint = fingerprint;
    }
    if let Some(pending) = patch.cache_boundary_pending {
        thread.cache_boundary_pending = if pending.is_empty() {
            None
        } else {
            Some(pending)
        };
    }
    upsert_thread(conn, &thread)
}

pub(super) fn load_messages(conn: &Connection, thread_id: &str) -> rusqlite::Result<String> {
    crate::storage::db::thread_content::read(conn, thread_id)
        .map(|v| v.unwrap_or_else(|| "[]".into()))
}

pub(super) fn save_backup(conn: &Connection, thread_id: &str, data: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO thread_backup (thread_id, content_json, updated_at) VALUES (?1, ?2, ?3)",
        params![thread_id, data, chrono::Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// 同前缀下的全部对话：`(id, 标题, created_at, meta_json)`。
///
/// 渠道对话的 id 由会话身份确定性派生，"当前在哪条对话里"因此可以直接从库里推导，不需要
/// 在内存或配置里再存一份指针——那份指针在进程重启后就会与库里的事实分叉。
///
/// 但排序键不再只有 `created_at`：用户能用 `!use` 挑回一条旧对话，那次选择记在
/// `meta_json` 里。解析与排序都留给上层（见 `ChannelThreads::session_threads`）——
/// `meta_json` 里可能是任何东西，让一条坏 JSON 把这个查询打成 `Err` 会让整个会话收不了消息。
pub(super) fn threads_with_prefix(
    conn: &Connection,
    prefix: &str,
) -> rusqlite::Result<Vec<(String, String, i64, String)>> {
    let mut statement = conn.prepare(
        "SELECT id, title, created_at, meta_json FROM thread WHERE id LIKE ?1 ESCAPE '\\'",
    )?;
    let escaped = format!(
        "{}%",
        prefix.replace('\\', "\\\\").replace(['%', '_'], "\\$0")
    );
    let rows = statement.query_map([escaped], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            get_i64_flexible(row, 2)?,
            row.get::<_, Option<String>>(3)?.unwrap_or_default(),
        ))
    })?;
    rows.collect()
}

/// 读 thread 的 `meta_json`（不存在或非法时给空对象）。
pub(super) fn thread_meta(conn: &Connection, thread_id: &str) -> rusqlite::Result<JsonMap> {
    let raw = conn
        .query_row(
            "SELECT meta_json FROM thread WHERE id = ?1",
            [thread_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or_default();
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub(super) fn bind_workspace(
    conn: &Connection,
    workspace_uuid: &str,
    thread_id: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
        params![workspace_uuid, thread_id],
    )?;
    Ok(())
}

fn legacy_messages(conversations_dir: &Path, thread_id: &str) -> Option<String> {
    let container = conversations_dir.join(thread_id).join("segments.json");
    if container.exists() {
        return std::fs::read_to_string(container).ok();
    }
    let flat = conversations_dir.join(format!("{thread_id}.json"));
    if flat.exists() {
        return std::fs::read_to_string(flat).ok();
    }
    None
}

pub(super) fn forked_from_meta_json(raw: &str) -> Option<ThreadForkOrigin> {
    let mut meta = serde_json::from_str::<JsonMap>(raw).ok()?;
    serde_json::from_value(meta.remove(FORKED_FROM_META_KEY)?).ok()
}

pub(super) fn thread_metadata_from_meta_json(
    raw: &str,
) -> (u64, String, String, String, String, Option<String>) {
    let meta = serde_json::from_str::<JsonMap>(raw).unwrap_or_default();
    let string_value = |key| {
        meta.get(key)
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    (
        meta.get(CACHE_EPOCH_META_KEY)
            .and_then(serde_json::Value::as_u64)
            .unwrap_or_else(default_cache_epoch)
            .max(default_cache_epoch()),
        string_value(HISTORY_TRIM_FINGERPRINT_META_KEY),
        string_value(STRUCTURE_FINGERPRINT_META_KEY),
        string_value(SCOPE_FINGERPRINT_META_KEY),
        string_value(MODEL_CONFIG_FINGERPRINT_META_KEY),
        meta.get(CACHE_BOUNDARY_PENDING_META_KEY)
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned),
    )
}

#[cfg(test)]
#[path = "thread_db/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "thread_db/fts_patch_tests.rs"]
mod fts_patch_tests;
