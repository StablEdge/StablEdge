//! 事件通道对账的读库部分。单独成函数，是为了整段跑在一条借出的 user.db 连接里，
//! 连接在起停长连接任务之前归还（对账按 `RECONCILE_SECONDS` 定时反复跑，每轮新开连接是热点之一）。

use std::collections::HashMap;

use rusqlite::Connection;

use super::inbox::reconcile_event_channels;
use super::worker_policy::channel_worker_policy;
use super::EventSpec;
use crate::plugin::manifest::PluginManifest;
use crate::state::AccountScopeSnapshot;

/// 当前账号应保持连接的事件通道：键 `user_hash:plugin_id:channel_id` → (通道清单指纹, 规格)。
pub(super) fn desired_channels(
    conn: &Connection,
    scope: &AccountScopeSnapshot,
) -> Result<HashMap<String, (String, EventSpec)>, String> {
    let raws = {
        let mut statement = conn
            .prepare(
                "SELECT manifest_json FROM plugin_registry
                 WHERE status='enabled' ORDER BY plugin_id",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        rows
    };
    let mut desired = HashMap::new();
    for raw in raws {
        let manifest: PluginManifest =
            serde_json::from_str(&raw).map_err(|error| error.to_string())?;
        reconcile_event_channels(conn, &manifest)?;
        for channel in &manifest.event_channels {
            let enabled = conn
                .query_row(
                    "SELECT enabled FROM plugin_event_channel
                     WHERE plugin_id=?1 AND channel_id=?2",
                    rusqlite::params![manifest.plugin_id, channel.id],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|error| error.to_string())?;
            if !enabled {
                continue;
            }
            let granted = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM plugin_worker_grant
                        WHERE plugin_id=?1 AND worker_id=?2
                          AND permission='events.connect' AND granted=1
                          AND revoked_at IS NULL
                    )",
                    rusqlite::params![manifest.plugin_id, channel.worker],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|error| error.to_string())?;
            if !granted {
                continue;
            }
            let policy = channel_worker_policy(&manifest.workers, &channel.worker)?;
            let spec = EventSpec {
                scope: scope.clone(),
                plugin_id: manifest.plugin_id.clone(),
                plugin_version: manifest.version.clone(),
                channel: channel.clone(),
                policy,
            };
            let key = format!("{}:{}:{}", scope.user_hash, manifest.plugin_id, channel.id);
            let fingerprint = serde_json::to_string(channel).map_err(|error| error.to_string())?;
            desired.insert(key, (fingerprint, spec));
        }
    }
    Ok(desired)
}
