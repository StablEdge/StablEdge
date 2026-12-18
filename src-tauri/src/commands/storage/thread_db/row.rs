//! `thread` 行 → [`ThreadInfo`] 的映射与列清单：`list_threads` / `get_thread` 与对话搜索共用，
//! 列的顺序与 [`row_to_thread`] 的下标一一对应，加列时两处一起改。

use super::{thread_metadata_from_meta_json, JsonMap, ThreadInfo, FORKED_FROM_META_KEY};

/// [`row_to_thread`] 读取的列（不带表别名）。
pub(super) const THREAD_SELECT_COLUMNS: &str = "id, title, created_at, updated_at, is_pinned, \
     msg_count, token_count, summary, workspace_uuid, meta_json, usage_segment_id, mode_signature, \
     archived_at";

pub(in crate::commands::storage) fn row_to_thread(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<ThreadInfo> {
    let raw = row
        .get_ref(9)?
        .as_str()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    let mut meta = serde_json::from_str::<JsonMap>(raw).unwrap_or_default();
    let forked_from: Option<super::ThreadForkOrigin> = meta
        .remove(FORKED_FROM_META_KEY)
        .and_then(|value| serde_json::from_value(value).ok());
    let (
        cache_epoch,
        history_trim_fingerprint,
        structure_fingerprint,
        scope_fingerprint,
        model_config_fingerprint,
        cache_boundary_pending,
    ) = thread_metadata_from_meta_json(&meta);
    Ok(ThreadInfo {
        id: row.get(0)?,
        title: row.get(1)?,
        created_at: get_i64_flexible(row, 2)?,
        updated_at: get_i64_flexible(row, 3)?,
        is_pinned: row.get::<_, i64>(4)? != 0,
        msg_count: get_i64_flexible(row, 5)?,
        token_count: get_i64_flexible(row, 6)?,
        summary: row.get(7)?,
        workspace_uuid: row.get(8)?,
        cache_epoch,
        history_trim_fingerprint,
        structure_fingerprint,
        scope_fingerprint,
        model_config_fingerprint,
        cache_boundary_pending,
        usage_segment_id: row.get(10)?,
        mode_signature: row.get(11)?,
        forked_from,
        archived_at: row.get(12)?,
    })
}

pub(super) fn get_i64_flexible(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<i64> {
    use rusqlite::types::ValueRef;

    match row.get_ref(idx)? {
        ValueRef::Integer(v) => Ok(v),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .and_then(|s| s.parse::<i64>().ok())
            .ok_or_else(|| {
                rusqlite::Error::InvalidColumnType(
                    idx,
                    row.as_ref()
                        .column_name(idx)
                        .unwrap_or("<unknown>")
                        .to_string(),
                    rusqlite::types::Type::Text,
                )
            }),
        other => Err(rusqlite::Error::InvalidColumnType(
            idx,
            row.as_ref()
                .column_name(idx)
                .unwrap_or("<unknown>")
                .to_string(),
            other.data_type(),
        )),
    }
}
