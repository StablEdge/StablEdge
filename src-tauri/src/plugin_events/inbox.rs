//! 事件通道与 inbox 的持久化：`plugin_event_channel` 连接状态、`plugin_event_inbox` 去重投递队列。

use std::collections::HashSet;

use rusqlite::OptionalExtension;
use serde_json::Value;

use crate::plugin::manifest::PluginManifest;
use crate::storage::db::user_schema::open_user_db;

use super::{EventSpec, MAX_INBOX_ITEMS_PER_CHANNEL};

pub(super) fn reconcile_event_channels(
    conn: &rusqlite::Connection,
    manifest: &PluginManifest,
) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp_millis();
    let declared = manifest
        .event_channels
        .iter()
        .map(|channel| channel.id.as_str())
        .collect::<HashSet<_>>();
    let existing = {
        let mut statement = conn
            .prepare("SELECT channel_id FROM plugin_event_channel WHERE plugin_id=?1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([&manifest.plugin_id], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        rows
    };
    for channel_id in existing {
        if !declared.contains(channel_id.as_str()) {
            conn.execute(
                "DELETE FROM plugin_event_channel WHERE plugin_id=?1 AND channel_id=?2",
                rusqlite::params![manifest.plugin_id, channel_id],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    for channel in &manifest.event_channels {
        let kind = serde_json::to_value(channel.kind)
            .ok()
            .and_then(|value| value.as_str().map(str::to_owned))
            .ok_or_else(|| "PLUGIN_EVENT_KIND_INVALID".to_owned())?;
        // reconcile 每 15 秒跑一次；声明没变时 WHERE 让 upsert 什么都不写，空闲时不产生写库。
        conn.execute(
            "INSERT INTO plugin_event_channel (
                plugin_id, plugin_version, channel_id, worker_id, kind, operation, url,
                enabled, connection_state, created_at, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'idle',?9,?9)
             ON CONFLICT(plugin_id, channel_id) DO UPDATE SET
                plugin_version=excluded.plugin_version,
                worker_id=excluded.worker_id,
                kind=excluded.kind,
                operation=excluded.operation,
                url=excluded.url,
                updated_at=excluded.updated_at
             WHERE plugin_event_channel.plugin_version IS NOT excluded.plugin_version
                OR plugin_event_channel.worker_id IS NOT excluded.worker_id
                OR plugin_event_channel.kind IS NOT excluded.kind
                OR plugin_event_channel.operation IS NOT excluded.operation
                OR plugin_event_channel.url IS NOT excluded.url",
            rusqlite::params![
                manifest.plugin_id,
                manifest.version,
                channel.id,
                channel.worker,
                kind,
                channel.operation,
                channel.url,
                channel.default_enabled,
                now,
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    conn.execute(
        "DELETE FROM plugin_event_inbox
         WHERE status='delivered' AND delivered_at IS NOT NULL AND delivered_at<?1",
        [now - 7 * 24 * 60 * 60 * 1000],
    )
    .map_err(|error| error.to_string())?;
    conn.execute(
        "UPDATE plugin_event_inbox SET status='pending', updated_at=?1
         WHERE status='delivering' AND updated_at<?2",
        rusqlite::params![now, now - 5 * 60 * 1000],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn load_channel_state(
    spec: &EventSpec,
) -> Result<(u32, Option<String>, Option<i64>), String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT failure_count, last_event_id, backoff_until FROM plugin_event_channel
         WHERE plugin_id=?1 AND channel_id=?2 AND enabled=1",
        rusqlite::params![spec.plugin_id, spec.channel.id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .map_err(|error| error.to_string())
}

pub(super) fn update_channel_connected(spec: &EventSpec) -> Result<(), String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE plugin_event_channel
         SET connection_state='connected', failure_count=0, backoff_until=NULL,
             last_connected_at=?3, last_error_code=NULL, updated_at=?3
         WHERE plugin_id=?1 AND channel_id=?2",
        rusqlite::params![spec.plugin_id, spec.channel.id, now],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn update_channel_connection(
    spec: &EventSpec,
    state: &str,
    failure_count: u32,
    backoff_until: Option<i64>,
    error_code: Option<&str>,
) -> Result<(), String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE plugin_event_channel
         SET connection_state=?3, failure_count=?4, backoff_until=?5,
             last_error_code=?6, updated_at=?7
         WHERE plugin_id=?1 AND channel_id=?2",
        rusqlite::params![
            spec.plugin_id,
            spec.channel.id,
            state,
            failure_count,
            backoff_until,
            error_code,
            now,
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn prepare_inbox_delivery(
    spec: &EventSpec,
    event_id: &str,
    params_json: &str,
    received_at: i64,
) -> Result<Option<(String, String)>, String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let existing = conn
        .query_row(
            "SELECT status, payload_json FROM plugin_event_inbox
             WHERE plugin_id=?1 AND channel_id=?2 AND event_id=?3",
            rusqlite::params![spec.plugin_id, spec.channel.id, event_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some((status, stored)) = existing {
        return Ok((status != "delivered").then(|| (event_id.to_owned(), stored)));
    }
    let queued: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM plugin_event_inbox
             WHERE plugin_id=?1 AND channel_id=?2 AND status!='delivered'",
            rusqlite::params![spec.plugin_id, spec.channel.id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if queued >= MAX_INBOX_ITEMS_PER_CHANNEL {
        return Err("PLUGIN_EVENT_INBOX_FULL".to_owned());
    }
    conn.execute(
        "INSERT OR IGNORE INTO plugin_event_inbox (
            plugin_id, channel_id, event_id, payload_json, status,
            attempt_count, received_at, updated_at
         ) VALUES (?1,?2,?3,?4,'pending',0,?5,?5)",
        rusqlite::params![
            spec.plugin_id,
            spec.channel.id,
            event_id,
            params_json,
            received_at,
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(Some((event_id.to_owned(), params_json.to_owned())))
}

pub(super) fn pending_inbox(
    spec: &EventSpec,
    limit: usize,
) -> Result<Vec<(String, String)>, String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let mut statement = conn
        .prepare(
            "SELECT event_id, payload_json FROM plugin_event_inbox
             WHERE plugin_id=?1 AND channel_id=?2 AND status='pending'
             ORDER BY received_at LIMIT ?3",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            rusqlite::params![spec.plugin_id, spec.channel.id, limit as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

pub(super) fn mark_inbox_attempt(spec: &EventSpec, event_id: &str) -> Result<(), String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let updated = conn
        .execute(
            "UPDATE plugin_event_inbox
         SET status='delivering', attempt_count=attempt_count+1, updated_at=?4
         WHERE plugin_id=?1 AND channel_id=?2 AND event_id=?3 AND status='pending'",
            rusqlite::params![
                spec.plugin_id,
                spec.channel.id,
                event_id,
                chrono::Utc::now().timestamp_millis(),
            ],
        )
        .map_err(|error| error.to_string())?;
    if updated != 1 {
        return Err("PLUGIN_EVENT_DELIVERY_IN_FLIGHT".to_owned());
    }
    Ok(())
}

pub(super) fn finish_inbox_delivery(
    spec: &EventSpec,
    event_id: &str,
    params_json: &str,
) -> Result<(), String> {
    let mut conn = open_user_db(&spec.scope.user_root).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    let last_event_id = serde_json::from_str::<Value>(params_json)
        .ok()
        .and_then(|value| {
            value
                .pointer("/event/id")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
    let transaction = conn.transaction().map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE plugin_event_inbox
             SET status='delivered', delivered_at=?4, last_error_code=NULL, updated_at=?4
             WHERE plugin_id=?1 AND channel_id=?2 AND event_id=?3",
            rusqlite::params![spec.plugin_id, spec.channel.id, event_id, now],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE plugin_event_channel
             SET last_event_id=COALESCE(?3,last_event_id), last_event_at=?4,
                 failure_count=0, last_error_code=NULL, updated_at=?4
             WHERE plugin_id=?1 AND channel_id=?2",
            rusqlite::params![spec.plugin_id, spec.channel.id, last_event_id, now],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM plugin_event_inbox
             WHERE plugin_id=?1 AND channel_id=?2 AND status='delivered'
               AND rowid NOT IN (
                 SELECT rowid FROM plugin_event_inbox
                 WHERE plugin_id=?1 AND channel_id=?2 AND status='delivered'
                 ORDER BY delivered_at DESC LIMIT ?3
               )",
            rusqlite::params![spec.plugin_id, spec.channel.id, MAX_INBOX_ITEMS_PER_CHANNEL],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

pub(super) fn fail_inbox_delivery(
    spec: &EventSpec,
    event_id: &str,
    error: &str,
) -> Result<(), String> {
    let conn = open_user_db(&spec.scope.user_root).map_err(|db_error| db_error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE plugin_event_inbox
         SET status='pending', last_error_code=?4, updated_at=?5
         WHERE plugin_id=?1 AND channel_id=?2 AND event_id=?3",
        rusqlite::params![
            spec.plugin_id,
            spec.channel.id,
            event_id,
            error.split(':').next().unwrap_or(error),
            now,
        ],
    )
    .map_err(|db_error| db_error.to_string())?;
    Ok(())
}
