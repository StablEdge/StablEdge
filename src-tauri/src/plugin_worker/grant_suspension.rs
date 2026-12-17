//! 插件停用 / 启用时 `plugin_worker_grant` 的暂停与恢复，以及 Worker 页授予 / 撤销的写入。
//!
//! 停用只「暂停」授权：`granted` 保持 1，只写 `revoked_at`。所有读这张表的地方都要求
//! `granted=1 AND revoked_at IS NULL`，所以暂停期间这些授权一律不生效；启用时再把它们恢复。
//! 用户自己撤销的行是 `granted=0`，暂停和恢复都不碰它。卸载走
//! [`super::resolver::revoke_plugin_grants`]，连暂停的行一起作废成 `granted=0`，重装后不会被恢复。
//!
//! 以前停用直接写 `granted=0`，启用也不恢复：必需的宿主权限（如 `system.metrics.read`）从此
//! 没有入口能再打开，trusted 执行策略和 Worker 页授过的权限也全部丢失。启用时顺带按清单把
//! 必需的宿主权限补回已授予，按旧逻辑停用过的插件启用一次即可自愈；其余旧行分不清是用户
//! 撤销的还是停用撤销的，保持原状。

use std::path::Path;

use rusqlite::{params, Transaction};

use crate::commands::error::SerializableError;
use crate::plugin::host_permissions::{is_supported, HOST_WORKER_ID};
use crate::plugin::manifest::PluginManifest;
use crate::storage::db::busy::immediate_with_retry;
use crate::storage::db::user_schema::open_user_db;

/// 启用时恢复授权失败的错误码。
pub const PLUGIN_WORKER_GRANT_RESUME_FAILED: &str = "PLUGIN_WORKER_GRANT_RESUME_FAILED";
/// 停用暂停、卸载撤销失败的错误码（沿用改动前停用与卸载共用的码）。
const PLUGIN_WORKER_REVOKE_FAILED: &str = "PLUGIN_WORKER_REVOKE_FAILED";

/// Worker 页授予或撤销一项权限（`plugin_worker_grant_permission` 命令的写入本体）。
/// 用户撤销写 `granted=0`，与停用暂停的 `granted=1` 区分开，重新启用时不会被恢复。
/// `agent.context` / `agent.events` 先记下 Q-169 起点再写，这一行的 `granted_at` 必不早于起点。
pub fn write_worker_permission_grant(
    user_root: &Path,
    plugin_id: &str,
    worker_id: &str,
    permission: &str,
    scope_json: &str,
    granted: bool,
) -> rusqlite::Result<()> {
    let conn = open_user_db(user_root)?;
    super::agent_grant_epoch::min_granted_at(&conn, permission)?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted,
            granted_at, revoked_at
         ) VALUES (?1, ?2, ?3, ?4, 'sandbox', ?5, ?6, ?7)
         ON CONFLICT(plugin_id, worker_id, permission, scope_id) DO UPDATE SET
            granted=excluded.granted, granted_at=excluded.granted_at,
            revoked_at=excluded.revoked_at",
        params![
            plugin_id,
            worker_id,
            permission,
            scope_json,
            i64::from(granted),
            now,
            (!granted).then_some(now),
        ],
    )?;
    Ok(())
}

/// 停用命令用：暂停授权，失败按可重试报。
pub fn suspend_for_disable(user_root: &Path, plugin_id: &str) -> Result<(), SerializableError> {
    suspend_plugin_grants(user_root, plugin_id)
        .map_err(|error| SerializableError::retryable(PLUGIN_WORKER_REVOKE_FAILED, error))
}

/// 卸载命令用：彻底撤销授权（含暂停的行），失败按可重试报。
pub fn revoke_for_uninstall(user_root: &Path, plugin_id: &str) -> Result<(), SerializableError> {
    super::resolver::revoke_plugin_grants(user_root, plugin_id)
        .map_err(|error| SerializableError::retryable(PLUGIN_WORKER_REVOKE_FAILED, error))
}

/// 停用：暂停该插件当前生效的全部授权（含 `host` 面宿主权限与执行策略）。
pub fn suspend_plugin_grants(user_root: &Path, plugin_id: &str) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE plugin_worker_grant SET revoked_at=?2
         WHERE plugin_id=?1 AND granted=1 AND revoked_at IS NULL",
        params![plugin_id, now],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// 启用：恢复停用时暂停的授权，并把清单里必需的宿主权限补回已授予。
pub fn resume_plugin_grants(user_root: &Path, manifest: &PluginManifest) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    immediate_with_retry(&conn, |tx| resume_plugin_grants_tx(tx, manifest))
        .map_err(|error| error.to_string())
}

fn resume_plugin_grants_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE plugin_worker_grant SET revoked_at=NULL
         WHERE plugin_id=?1 AND granted=1 AND revoked_at IS NOT NULL",
        params![manifest.plugin_id],
    )?;
    let now = chrono::Utc::now().timestamp_millis();
    let required_host = manifest.requested_permissions.iter().filter(|request| {
        request.worker == HOST_WORKER_ID && !request.optional && is_supported(&request.permission)
    });
    for request in required_host {
        // 必需的宿主权限安装时已经同意，用户也没有入口撤销它；`granted=0` 只可能是旧版停用留下的。
        tx.execute(
            "UPDATE plugin_worker_grant SET granted=1, granted_at=?3, revoked_at=NULL
             WHERE plugin_id=?1 AND worker_id=?2 AND permission=?4 AND granted=0",
            params![manifest.plugin_id, HOST_WORKER_ID, now, request.permission],
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "grant_suspension_tests.rs"]
mod tests;
