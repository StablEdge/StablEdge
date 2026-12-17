//! Q-169：Worker 的 `agent.context` / `agent.events` 只认 7c-2 / 7c-3 上线之后授予的行。
//!
//! 这两项在 7c 之前就能在 Worker 页授予，但当时授了没有任何效果；7c-2 起 Worker 能读 Agent
//! 绑定的界面快照，7c-3 起能收 Agent 事件，旧的同意不能直接变成新的能力。新版本第一次判定、
//! 列出或写入这两项授权时，在 `app_meta` 记下起点（[`APP_META_KEY_AGENT_GRANTS_SINCE`]，Unix
//! 毫秒，只写一次）；此后只有 `granted_at` 不早于起点的行算数。旧行原样保留、不改数据，授权页
//! 显示「需重新确认」，用户重新授予即写入新的 `granted_at`。其余权限（含 `storage.kv`）不受影响。
//!
//! Worker 权限是否生效也在这里一处判定（[`worker_permission_in_effect`]）：Worker 宿主调用与
//! `control.agent_event` 收件人都走它，口径不会分叉。
//!
//! 已知边界：装回不认这个键的旧版本后再授予、再升级回来，那一行会被当作新授权。
//! 回滚：备份 user.db 后删除该键；下次判定重新记起点，届时已有的两项授权都要重新确认。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::plugin::host_permissions::{
    HOST_WORKER_ID, PERMISSION_AGENT_CONTEXT, PERMISSION_AGENT_EVENTS,
};
use crate::plugin_worker::broker::service_policy::SERVICE_POLICY_PERMISSION;
use crate::storage::db::user_schema::open_user_db;

/// `app_meta` 里记起点的键。
pub const APP_META_KEY_AGENT_GRANTS_SINCE: &str = "plugin_worker_agent_grants_since";

/// 只认起点之后授权行的权限。
const RECONFIRM_PERMISSIONS: &[&str] = &[PERMISSION_AGENT_CONTEXT, PERMISSION_AGENT_EVENTS];

/// 执行策略授权行的 `permission`（见 `plugin::worker_policy_grants`）；它与服务策略各有列表，
/// 不进 Worker 权限列表。
const EXECUTION_POLICY_PERMISSION: &str = "execution_policy";

/// 一条未撤销的 Worker 权限授权（不含 `host` 面与执行 / 服务策略）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginWorkerPermissionGrant {
    pub plugin_id: String,
    pub worker_id: String,
    pub permission: String,
    /// true：这行是 7c 之前授予的 `agent.context` / `agent.events`，现在不生效，需要用户重新授予。
    pub needs_reconfirm: bool,
}

pub fn requires_reconfirm_epoch(permission: &str) -> bool {
    RECONFIRM_PERMISSIONS.contains(&permission)
}

fn read_since(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    let value = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key=?1",
            [APP_META_KEY_AGENT_GRANTS_SINCE],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    value
        .map(|raw| {
            raw.parse::<i64>().map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .transpose()
}

/// 起点（Unix 毫秒）；还没有就以当前时刻写入。并发写入以先写成的为准，之后不再变。
pub fn grants_since(conn: &Connection) -> rusqlite::Result<i64> {
    if let Some(since) = read_since(conn)? {
        return Ok(since);
    }
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR IGNORE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![APP_META_KEY_AGENT_GRANTS_SINCE, now.to_string()],
    )?;
    read_since(conn)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// 该权限的授权行至少要多晚授予才算数；不受 Q-169 约束的权限返回 `None`。
pub fn min_granted_at(conn: &Connection, permission: &str) -> rusqlite::Result<Option<i64>> {
    if requires_reconfirm_epoch(permission) {
        grants_since(conn).map(Some)
    } else {
        Ok(None)
    }
}

/// 插件已启用、该 Worker 的这项权限已授予且未撤销（停用暂停的不算），并且按 Q-169 是起点之后
/// 授予的。
pub fn worker_permission_in_effect(
    conn: &Connection,
    plugin_id: &str,
    worker_id: &str,
    permission: &str,
) -> rusqlite::Result<bool> {
    let since = min_granted_at(conn, permission)?;
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1
            FROM plugin_worker_grant grant_record
            JOIN plugin_registry plugin ON plugin.plugin_id=grant_record.plugin_id
            WHERE grant_record.plugin_id=?1
              AND grant_record.worker_id=?2
              AND grant_record.permission=?3
              AND grant_record.granted=1
              AND grant_record.revoked_at IS NULL
              AND (?4 IS NULL OR grant_record.granted_at>=?4)
              AND plugin.status='enabled'
        )",
        params![plugin_id, worker_id, permission, since],
        |row| row.get::<_, bool>(0),
    )
}

/// 未撤销的 Worker 权限授权；`plugin_id` 为 `None` 时列出全部插件。按插件、Worker、权限排序，
/// 同一权限多个范围只列一次（任一范围是新授权就不算需重新确认）。
pub fn list_worker_permission_grants(
    user_root: &Path,
    plugin_id: Option<&str>,
) -> rusqlite::Result<Vec<PluginWorkerPermissionGrant>> {
    let conn = open_user_db(user_root)?;
    let since = grants_since(&conn)?;
    let mut statement = conn.prepare(
        "SELECT plugin_id, worker_id, permission, MAX(granted_at) FROM plugin_worker_grant
         WHERE worker_id!=?1 AND permission NOT IN (?2, ?3)
           AND granted=1 AND revoked_at IS NULL
           AND (?4 IS NULL OR plugin_id=?4)
         GROUP BY plugin_id, worker_id, permission
         ORDER BY plugin_id, worker_id, permission",
    )?;
    let rows = statement.query_map(
        params![
            HOST_WORKER_ID,
            EXECUTION_POLICY_PERMISSION,
            SERVICE_POLICY_PERMISSION,
            plugin_id
        ],
        |row| {
            let permission: String = row.get(2)?;
            let latest: i64 = row.get(3)?;
            Ok(PluginWorkerPermissionGrant {
                plugin_id: row.get(0)?,
                worker_id: row.get(1)?,
                needs_reconfirm: requires_reconfirm_epoch(&permission) && latest < since,
                permission,
            })
        },
    )?;
    rows.collect()
}

#[cfg(test)]
#[path = "agent_grant_epoch_tests.rs"]
mod tests;
