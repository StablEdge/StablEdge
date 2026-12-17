use crate::storage::db::busy::immediate_with_retry;
use crate::storage::db::{user_db_pool::with_user_db, user_schema::open_user_db};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;

use super::host_permissions::PluginHostPermissionGrant;
use super::layout::STUDIO_PREVIEW_PLUGIN_ID;
use super::manifest::PluginManifest;
use super::registry_permissions::populate_workspace_permissions;
pub use super::registry_permissions::{
    PluginWorkspacePermissionGrant, PluginWorkspacePermissionState,
};
use super::trust::{PluginInstallAttribution, TRUST_OFFICIAL};

/// [`PluginRegistry::tombstone`] 写入的卸载墓碑状态。
pub const STATUS_UNINSTALLED: &str = "uninstalled";
pub const STATUS_ENABLED: &str = "enabled";
pub const STATUS_DISABLED: &str = "disabled";

const RECORD_COLUMNS: &str = "SELECT plugin_id, version, source, status, manifest_json, \
     permissions_json, installed_at, updated_at, trust_level, installed_by_user_id, \
     installed_by_device_id FROM plugin_registry";

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct PluginRecord {
    pub plugin_id: String,
    pub version: String,
    pub source: String,
    pub status: String,
    pub manifest: PluginManifest,
    pub permissions: Vec<String>,
    pub granted_permissions: Vec<String>,
    pub workspace_permissions: Vec<PluginWorkspacePermissionState>,
    pub host_permissions: Vec<PluginHostPermissionGrant>,
    pub installed_at: i64,
    pub updated_at: i64,
    pub trust_level: String,
    pub installed_by: Option<PluginInstallAttribution>,
}

#[derive(Clone)]
pub struct PluginRegistry {
    account_scope: Option<Arc<crate::state::AccountScope>>,
    static_user_root: PathBuf,
}

impl PluginRegistry {
    #[cfg(test)]
    pub fn new(user_root: PathBuf) -> Self {
        Self {
            account_scope: None,
            static_user_root: user_root,
        }
    }

    pub fn for_account_scope(account_scope: Arc<crate::state::AccountScope>) -> Self {
        Self {
            account_scope: Some(account_scope),
            static_user_root: PathBuf::new(),
        }
    }

    pub(super) fn user_root(&self) -> PathBuf {
        self.account_scope
            .as_ref()
            .map(|scope| scope.snapshot().user_root)
            .unwrap_or_else(|| self.static_user_root.clone())
    }

    /// 已安装插件：卸载墓碑与预览锚点行在填授权前即被排除；看墓碑用 [`Self::get`]。
    pub fn list(&self) -> rusqlite::Result<Vec<PluginRecord>> {
        with_user_db(&self.user_root(), |conn| {
            let filter = "WHERE plugin_id!=?1 AND status!=?2 ORDER BY plugin_id";
            let mut stmt = conn.prepare(&format!("{RECORD_COLUMNS} {filter}"))?;
            let excluded = [STUDIO_PREVIEW_PLUGIN_ID, STATUS_UNINSTALLED];
            let rows = stmt.query_map(excluded, record_from_row)?;
            let mut records = rows.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(stmt);
            for record in &mut records {
                populate_workspace_permissions(conn, record)?;
                record.host_permissions = self.list_host_permissions(&record.plugin_id)?;
            }
            Ok(records)
        })
    }

    pub fn get(&self, plugin_id: &str) -> rusqlite::Result<Option<PluginRecord>> {
        let mut record = with_user_db(&self.user_root(), |conn| query_record(conn, plugin_id))?;
        if let Some(record) = &mut record {
            record.host_permissions = self.list_host_permissions(&record.plugin_id)?;
        }
        Ok(record)
    }

    pub fn upsert(
        &self,
        manifest: &PluginManifest,
        source: &str,
        status: &str,
        package_hash: &str,
        permissions: &[String],
    ) -> rusqlite::Result<()> {
        self.upsert_with_trust(
            manifest,
            source,
            status,
            package_hash,
            permissions,
            TRUST_OFFICIAL,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_with_trust(
        &self,
        manifest: &PluginManifest,
        source: &str,
        status: &str,
        package_hash: &str,
        permissions: &[String],
        trust_level: &str,
        installed_by: Option<&PluginInstallAttribution>,
    ) -> rusqlite::Result<()> {
        let conn = open_user_db(&self.user_root())?;
        immediate_with_retry(&conn, |tx| {
            upsert_record_tx(
                tx,
                manifest,
                source,
                status,
                package_hash,
                permissions,
                trust_level,
                installed_by,
            )
        })
    }

    pub fn set_status(&self, plugin_id: &str, status: &str) -> rusqlite::Result<bool> {
        let conn = open_user_db(&self.user_root())?;
        Ok(conn.execute(
            "UPDATE plugin_registry SET status=?2, updated_at=?3 WHERE plugin_id=?1",
            params![plugin_id, status, chrono::Utc::now().timestamp()],
        )? > 0)
    }

    #[cfg(test)]
    pub fn remove(&self, plugin_id: &str) -> rusqlite::Result<()> {
        let mut conn = open_user_db(&self.user_root())?;
        let tx = conn.transaction()?;
        for sql in [
            "DELETE FROM plugin_sync_job WHERE plugin_id=?1",
            "DELETE FROM plugin_permission WHERE plugin_id=?1",
            "DELETE FROM plugin_source WHERE plugin_id=?1",
            "DELETE FROM plugin_registry WHERE plugin_id=?1",
        ] {
            tx.execute(sql, [plugin_id])?;
        }
        tx.commit()
    }

    /// 卸载墓碑：清掉 source / permission / sync job，但保留 `uninstalled`
    /// 状态用于稳定表达生命周期。后续安装同一插件时由 upsert 覆盖。
    pub fn tombstone(&self, plugin_id: &str) -> rusqlite::Result<()> {
        let mut conn = open_user_db(&self.user_root())?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM plugin_sync_job WHERE plugin_id=?1",
            [plugin_id],
        )?;
        tx.execute(
            "DELETE FROM plugin_permission WHERE plugin_id=?1",
            [plugin_id],
        )?;
        tx.execute("DELETE FROM plugin_source WHERE plugin_id=?1", [plugin_id])?;
        tx.execute(
            "UPDATE plugin_registry SET status='uninstalled', updated_at=?2 WHERE plugin_id=?1",
            params![plugin_id, chrono::Utc::now().timestamp()],
        )?;
        tx.commit()
    }
}

/// 按 id 读注册表行并带上 workspace 授权；不读宿主授权，因为宿主授权的懒初始化会另开连接
/// 写库，在调用方持有的写事务里会自锁。安装事务内重读旧记录用它。
pub(super) fn query_record(
    conn: &Connection,
    plugin_id: &str,
) -> rusqlite::Result<Option<PluginRecord>> {
    let mut record = conn
        .query_row(
            &format!("{RECORD_COLUMNS} WHERE plugin_id=?1"),
            [plugin_id],
            record_from_row,
        )
        .optional()?;
    if let Some(record) = &mut record {
        populate_workspace_permissions(conn, record)?;
    }
    Ok(record)
}

/// 注册表行的写入本体；事务由调用方持有，安装时与各授权表共用同一个 IMMEDIATE 事务。
#[allow(clippy::too_many_arguments)]
pub(super) fn upsert_record_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
    source: &str,
    status: &str,
    package_hash: &str,
    permissions: &[String],
    trust_level: &str,
    installed_by: Option<&PluginInstallAttribution>,
) -> rusqlite::Result<()> {
    let now = chrono::Utc::now().timestamp();
    tx.execute(
        "INSERT INTO plugin_registry \
             (plugin_id, version, source, status, manifest_json, package_hash, signature, \
              permissions_json, installed_at, updated_at, trust_level, installed_by_user_id, \
              installed_by_device_id) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,?10,?11,?12) \
             ON CONFLICT(plugin_id) DO UPDATE SET version=excluded.version, source=excluded.source, \
             status=excluded.status, manifest_json=excluded.manifest_json, \
             package_hash=excluded.package_hash, signature=excluded.signature, \
             permissions_json=excluded.permissions_json, updated_at=excluded.updated_at, \
             trust_level=excluded.trust_level, installed_by_user_id=excluded.installed_by_user_id, \
             installed_by_device_id=excluded.installed_by_device_id",
        params![
            manifest.plugin_id,
            manifest.version,
            source,
            status,
            serde_json::to_string(manifest).map_err(json_error)?,
            package_hash,
            manifest.signature.as_deref().unwrap_or_default(),
            serde_json::to_string(permissions).map_err(json_error)?,
            now,
            trust_level,
            installed_by.map(|value| value.user_id.as_str()),
            installed_by.map(|value| value.device_id.as_str()),
        ],
    )?;
    Ok(())
}

fn record_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PluginRecord> {
    let manifest_json: String = row.get(4)?;
    let permissions_json: String = row.get(5)?;
    Ok(PluginRecord {
        plugin_id: row.get(0)?,
        version: row.get(1)?,
        source: row.get(2)?,
        status: row.get(3)?,
        manifest: serde_json::from_str(&manifest_json).map_err(json_error)?,
        permissions: serde_json::from_str(&permissions_json).map_err(json_error)?,
        granted_permissions: Vec::new(),
        workspace_permissions: Vec::new(),
        host_permissions: Vec::new(),
        installed_at: row.get(6)?,
        updated_at: row.get(7)?,
        trust_level: row.get(8)?,
        installed_by: attribution_from_row(row, 9, 10)?,
    })
}

fn attribution_from_row(
    row: &rusqlite::Row<'_>,
    user_index: usize,
    device_index: usize,
) -> rusqlite::Result<Option<PluginInstallAttribution>> {
    let user_id: Option<String> = row.get(user_index)?;
    let device_id: Option<String> = row.get(device_index)?;
    Ok(match (user_id, device_id) {
        (Some(user_id), Some(device_id)) => Some(PluginInstallAttribution::new(user_id, device_id)),
        _ => None,
    })
}

pub(super) fn json_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
}

#[cfg(test)]
mod tests {
    use super::super::registry_permissions::{
        is_workspace_scoped_permission, WORKSPACE_SCOPED_PERMISSIONS,
    };

    #[test]
    fn workspace_scope_lookup_covers_known_permissions() {
        assert!(WORKSPACE_SCOPED_PERMISSIONS
            .iter()
            .all(|permission| is_workspace_scoped_permission(permission)));
        assert!(!is_workspace_scoped_permission("net.fetch"));
    }
}
