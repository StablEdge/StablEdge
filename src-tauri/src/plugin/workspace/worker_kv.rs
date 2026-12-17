//! Worker 的私有 KV（插件平台 7c-1，Worker 宿主调用 `host.kv.*`）。
//!
//! 和界面 KV 同在 `plugin_kv` 表，`workspace_id` 列填 Worker 作用域 `__worker__:<worker_id>`
//! （与 Worker Blob 同一前缀，见 `blob_store::WORKER_BLOB_SCOPE_PREFIX`）：按 Worker 隔离，
//! 读不到界面或同插件其他 Worker 的数据；只有每个插件的总配额与界面合计。授权由调用方
//! （`global_worker::manager::kv_host_calls`）按 `storage.kv` 判，这里只管存取。

use rusqlite::OptionalExtension;
use serde::Serialize;

use super::blob_store::worker_blob_scope;
use super::storage::validate_kv_key;
use super::{PluginWorkspaceError, PluginWorkspaceService};

/// `host.kv.list` 一页的默认与最大条数。
pub const WORKER_KV_LIST_DEFAULT_LIMIT: usize = 100;
pub const WORKER_KV_LIST_MAX_LIMIT: usize = 500;

/// `host.kv.list` 的一项：只给键名、大小和更新时间（Unix 秒），不给值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkerKvItem {
    pub key: String,
    pub size_bytes: u64,
    pub updated_at: i64,
}

/// `host.kv.list` 的一页；`next_cursor` 为 `None` 表示已到末尾。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkerKvPage {
    pub items: Vec<WorkerKvItem>,
    pub next_cursor: Option<String>,
}

/// 前缀可为空；非空时与键名同一字符集、同一长度上限。
fn validate_kv_prefix(prefix: &str) -> Result<(), PluginWorkspaceError> {
    if prefix.is_empty() {
        Ok(())
    } else {
        validate_kv_key(prefix)
    }
}

impl PluginWorkspaceService {
    pub fn worker_kv_get(
        &self,
        plugin_id: &str,
        worker_id: &str,
        key: &str,
    ) -> Result<Option<String>, PluginWorkspaceError> {
        validate_kv_key(key)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        conn.query_row(
            "SELECT value_json FROM plugin_kv WHERE plugin_id=?1 AND workspace_id=?2 AND key=?3",
            rusqlite::params![plugin_id, worker_blob_scope(worker_id), key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|_| PluginWorkspaceError::Storage)
    }

    /// `value_json` 由调用方从已解析的 JSON 序列化而来。
    pub fn worker_kv_set(
        &self,
        plugin_id: &str,
        worker_id: &str,
        key: &str,
        value_json: &str,
    ) -> Result<(), PluginWorkspaceError> {
        validate_kv_key(key)?;
        self.put_kv(plugin_id, &worker_blob_scope(worker_id), key, value_json)
    }

    /// 返回是否真的删掉了一项（键不存在时为 `false`，不算错误）。
    pub fn worker_kv_delete(
        &self,
        plugin_id: &str,
        worker_id: &str,
        key: &str,
    ) -> Result<bool, PluginWorkspaceError> {
        validate_kv_key(key)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let removed = conn
            .execute(
                "DELETE FROM plugin_kv WHERE plugin_id=?1 AND workspace_id=?2 AND key=?3",
                rusqlite::params![plugin_id, worker_blob_scope(worker_id), key],
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        Ok(removed > 0)
    }

    /// 按键名升序翻页。`cursor` 是上一页的 `next_cursor`（最后一个键），只返回比它大的键；
    /// 前缀用 `substr` 比对，不用 `LIKE`（键名里的 `_` 在 `LIKE` 里是通配符）。
    /// `limit` 由调用方限在 1..=[`WORKER_KV_LIST_MAX_LIMIT`]。
    pub fn worker_kv_list(
        &self,
        plugin_id: &str,
        worker_id: &str,
        prefix: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<WorkerKvPage, PluginWorkspaceError> {
        validate_kv_prefix(prefix)?;
        if let Some(cursor) = cursor {
            validate_kv_key(cursor)?;
        }
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let mut stmt = conn
            .prepare(
                "SELECT key, size_bytes, updated_at FROM plugin_kv
                 WHERE plugin_id=?1 AND workspace_id=?2
                   AND substr(key, 1, length(?3))=?3 AND key>?4
                 ORDER BY key LIMIT ?5",
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        // 多取一条，用来判断后面还有没有。
        let fetch = i64::try_from(limit + 1).map_err(|_| PluginWorkspaceError::Storage)?;
        let mut items = stmt
            .query_map(
                rusqlite::params![
                    plugin_id,
                    worker_blob_scope(worker_id),
                    prefix,
                    cursor.unwrap_or_default(),
                    fetch
                ],
                |row| {
                    Ok(WorkerKvItem {
                        key: row.get(0)?,
                        size_bytes: row.get::<_, i64>(1)?.max(0) as u64,
                        updated_at: row.get(2)?,
                    })
                },
            )
            .map_err(|_| PluginWorkspaceError::Storage)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let next_cursor = (items.len() > limit).then(|| {
            items.truncate(limit);
            items.last().map(|item| item.key.clone())
        });
        Ok(WorkerKvPage {
            items,
            next_cursor: next_cursor.flatten(),
        })
    }
}

#[cfg(test)]
#[path = "worker_kv_tests.rs"]
mod tests;
