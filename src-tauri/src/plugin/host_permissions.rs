use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use super::layout::STUDIO_PREVIEW_PLUGIN_ID;
use super::manifest::{PluginManifest, PluginRequestedPermission};
use super::registry::{PluginRegistry, STATUS_UNINSTALLED};
use crate::storage::db::busy::immediate_with_retry;
use crate::storage::db::{user_db_pool::with_user_db, user_schema::open_user_db};

pub const HOST_WORKER_ID: &str = "host";
pub const HOST_PERMISSION_NET_FETCH: &str = "net.fetch";
pub const HOST_PERMISSION_SYSTEM_METRICS_READ: &str = "system.metrics.read";
/// 敏感权限：放行局域网 / 本机地址（云元数据地址仍拒绝），只在 `net.fetch` 之上生效。
pub const HOST_PERMISSION_NET_LOCAL: &str = "net.local";
/// 插件私有 Blob 存储；Worker 的 `host.blob.read` / `host.blob.delete` 与
/// `host.net.fetch` 的 `response_type: "blob"` 都要求 Worker 自己获授它。
pub const PERMISSION_STORAGE_BLOB: &str = "storage.blob";
/// 插件私有 KV；界面的 `storage.get/set/delete` 与 Worker 的 `host.kv.*` 各自要求它。
pub const PERMISSION_STORAGE_KV: &str = "storage.kv";
/// 界面发布 / 读取给 Agent 的快照；Worker 的 `host.agent.context.get` 还要求 Worker 自己获授它。
pub const PERMISSION_AGENT_CONTEXT: &str = "agent.context";
/// 界面接收 Agent 的 `invoke_action`；Worker 获授后还能收 `control.agent_event` 推送。
pub const PERMISSION_AGENT_EVENTS: &str = "agent.events";
/// 让宿主替 Worker 建清单 `event_channels` 声明的长连接；事件通道对账只认这条 Worker 授权。
pub const PERMISSION_EVENTS_CONNECT: &str = "events.connect";

pub const SUPPORTED_HOST_PERMISSIONS: &[&str] = &[
    HOST_PERMISSION_NET_FETCH,
    HOST_PERMISSION_NET_LOCAL,
    HOST_PERMISSION_SYSTEM_METRICS_READ,
];

/// Worker 页可由用户授予 / 撤销的权限；其余权限（如 execution_policy）走专用流程。
/// 这是真实 Worker 拿到普通权限的唯一入口：安装时普通权限只写给 `host` 与界面 workspace，
/// 不写给 Worker，所以 Worker 读写 Blob、收 blob 型网络响应所需的 `storage.blob`
/// 必须在这里，否则这些宿主能力在生产里一律 `PLUGIN_WORKER_PERMISSION_DENIED`。
pub const WORKER_GRANTABLE_PERMISSIONS: &[&str] = &[
    "fs.source.read",
    HOST_PERMISSION_NET_FETCH,
    HOST_PERMISSION_NET_LOCAL,
    PERMISSION_STORAGE_KV,
    PERMISSION_STORAGE_BLOB,
    PERMISSION_AGENT_CONTEXT,
    PERMISSION_AGENT_EVENTS,
    "service.invoke",
    PERMISSION_EVENTS_CONNECT,
];

pub fn is_worker_grantable_permission(permission: &str) -> bool {
    WORKER_GRANTABLE_PERMISSIONS.contains(&permission)
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub struct PluginHostPermissionGrant {
    pub permission: String,
    pub scope_json: String,
    pub granted: bool,
}

pub fn is_supported(permission: &str) -> bool {
    SUPPORTED_HOST_PERMISSIONS.contains(&permission)
}

pub fn can_target_host(permission: &str) -> bool {
    is_supported(permission)
        || super::registry_permissions::WORKSPACE_SCOPED_PERMISSIONS.contains(&permission)
}

pub fn declaration<'a>(
    manifest: &'a PluginManifest,
    permission: &str,
) -> Option<&'a PluginRequestedPermission> {
    manifest.requested_permissions.iter().find(|request| {
        request.worker == HOST_WORKER_ID
            && request.permission == permission
            && is_supported(&request.permission)
    })
}

impl PluginRegistry {
    /// 读取时按清单懒初始化宿主授权行。保留 id 与卸载墓碑只读不写：它们不是可运行的插件，
    /// 读一次注册表不能给它们凭空写出 `plugin_worker_grant`；已有的行照常可读。
    fn ensure_host_permissions_initialized(&self, plugin_id: &str) -> rusqlite::Result<()> {
        if plugin_id == STUDIO_PREVIEW_PLUGIN_ID {
            return Ok(());
        }
        // 已有授权行时返回 None；连接在下面写库（replace_host_permissions 另借连接）之前已归还。
        let registered = with_user_db(&self.user_root(), |conn| {
            let existing = conn.query_row(
                "SELECT COUNT(*) FROM plugin_worker_grant
                 WHERE plugin_id=?1 AND worker_id=?2 AND permission!='execution_policy'",
                params![plugin_id, HOST_WORKER_ID],
                |row| row.get::<_, i64>(0),
            )?;
            if existing > 0 {
                return Ok(None);
            }
            conn.query_row(
                "SELECT manifest_json, status FROM plugin_registry WHERE plugin_id=?1",
                params![plugin_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
        })?;
        let Some((manifest_json, status)) = registered else {
            return Ok(());
        };
        if status == STATUS_UNINSTALLED {
            return Ok(());
        }
        let manifest: PluginManifest =
            serde_json::from_str(&manifest_json).map_err(super::registry::json_error)?;
        if manifest
            .requested_permissions
            .iter()
            .any(|request| request.worker == HOST_WORKER_ID && is_supported(&request.permission))
        {
            self.replace_host_permissions(&manifest, None)?;
        }
        Ok(())
    }

    pub fn replace_host_permissions(
        &self,
        manifest: &PluginManifest,
        selected_optional: Option<&[String]>,
    ) -> rusqlite::Result<()> {
        let conn = open_user_db(&self.user_root())?;
        immediate_with_retry(&conn, |tx| {
            replace_host_permissions_tx(tx, manifest, selected_optional)
        })
    }

    pub fn list_host_permissions(
        &self,
        plugin_id: &str,
    ) -> rusqlite::Result<Vec<PluginHostPermissionGrant>> {
        self.ensure_host_permissions_initialized(plugin_id)?;
        with_user_db(&self.user_root(), |conn| {
            let mut stmt = conn.prepare(
                "SELECT permission, scope_id, granted FROM plugin_worker_grant
                 WHERE plugin_id=?1 AND worker_id=?2 AND permission!='execution_policy'
                 ORDER BY permission",
            )?;
            let rows = stmt.query_map(params![plugin_id, HOST_WORKER_ID], |row| {
                Ok(PluginHostPermissionGrant {
                    permission: row.get(0)?,
                    scope_json: row.get(1)?,
                    granted: row.get::<_, i64>(2)? != 0,
                })
            })?;
            rows.collect()
        })
    }

    pub fn host_permission_granted(
        &self,
        plugin_id: &str,
        permission: &str,
    ) -> rusqlite::Result<bool> {
        self.ensure_host_permissions_initialized(plugin_id)?;
        with_user_db(&self.user_root(), |conn| {
            Ok(conn
                .query_row(
                    "SELECT granted FROM plugin_worker_grant
                     WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3
                       AND revoked_at IS NULL",
                    params![plugin_id, HOST_WORKER_ID, permission],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?
                .unwrap_or(0)
                != 0)
        })
    }

    pub fn set_optional_host_permission(
        &self,
        plugin_id: &str,
        permission: &str,
        granted: bool,
    ) -> rusqlite::Result<bool> {
        let Some(record) = self.get(plugin_id)? else {
            return Ok(false);
        };
        if !declaration(&record.manifest, permission).is_some_and(|request| request.optional) {
            return Ok(false);
        }
        let conn = open_user_db(&self.user_root())?;
        let now = chrono::Utc::now().timestamp_millis();
        Ok(conn.execute(
            "UPDATE plugin_worker_grant SET granted=?4, granted_at=?5, revoked_at=?6
             WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3",
            params![
                plugin_id,
                HOST_WORKER_ID,
                permission,
                granted,
                now,
                (!granted).then_some(now),
            ],
        )? > 0)
    }
}

/// [`PluginRegistry::replace_host_permissions`] 的写入本体，事务由调用方持有；先读旧可选授权
/// 再重建，读写必须在同一个 IMMEDIATE 事务里，否则 WAL 下会撞 `BUSY_SNAPSHOT`。
pub(super) fn replace_host_permissions_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
    selected_optional: Option<&[String]>,
) -> rusqlite::Result<()> {
    let mut previous = std::collections::HashMap::new();
    {
        let mut stmt = tx.prepare(
            "SELECT permission, granted FROM plugin_worker_grant
             WHERE plugin_id=?1 AND worker_id=?2 AND permission!='execution_policy'",
        )?;
        let rows = stmt.query_map(params![manifest.plugin_id, HOST_WORKER_ID], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })?;
        for row in rows {
            let (permission, granted) = row?;
            previous.insert(permission, granted);
        }
    }
    tx.execute(
        "DELETE FROM plugin_worker_grant
         WHERE plugin_id=?1 AND worker_id=?2 AND permission!='execution_policy'",
        params![manifest.plugin_id, HOST_WORKER_ID],
    )?;
    let now = chrono::Utc::now().timestamp_millis();
    for request in manifest
        .requested_permissions
        .iter()
        .filter(|request| request.worker == HOST_WORKER_ID && is_supported(&request.permission))
    {
        let granted = if !request.optional {
            true
        } else if let Some(selected) = selected_optional {
            selected.contains(&request.permission)
        } else {
            previous.get(&request.permission).copied().unwrap_or(false)
        };
        let scope_json =
            serde_json::to_string(&request.scope).map_err(super::registry::json_error)?;
        tx.execute(
            "INSERT INTO plugin_worker_grant (
                plugin_id, worker_id, permission, scope_id, policy, granted,
                granted_at, revoked_at
             ) VALUES (?1,?2,?3,?4,'host',?5,?6,?7)",
            params![
                manifest.plugin_id,
                HOST_WORKER_ID,
                request.permission,
                scope_json,
                granted,
                now,
                (!granted).then_some(now),
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_grantable_permissions_include_net_local_and_reject_others() {
        for permission in WORKER_GRANTABLE_PERMISSIONS {
            assert!(is_worker_grantable_permission(permission), "{permission}");
        }
        assert!(is_worker_grantable_permission(HOST_PERMISSION_NET_LOCAL));
        assert!(is_worker_grantable_permission(HOST_PERMISSION_NET_FETCH));
        assert!(is_worker_grantable_permission(PERMISSION_STORAGE_BLOB));
        // 事件通道对账要求 Worker 有 `events.connect` 授权，它不可授就永远建不了连。
        assert!(is_worker_grantable_permission(PERMISSION_EVENTS_CONNECT));
        for permission in [
            "execution_policy",
            HOST_PERMISSION_SYSTEM_METRICS_READ,
            "",
            "NET.LOCAL",
            "net.local ",
        ] {
            assert!(!is_worker_grantable_permission(permission), "{permission}");
        }
    }
}

#[cfg(test)]
#[path = "host_permissions_lazy_tests.rs"]
mod lazy_tests;
