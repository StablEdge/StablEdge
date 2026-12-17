use rusqlite::OptionalExtension;

use crate::plugin::generated_workspace_protocol::methods;
use crate::storage::db::busy::immediate_with_retry_as;

use super::{
    PluginWorkspaceError, PluginWorkspaceKvRequest, PluginWorkspaceKvSetRequest,
    PluginWorkspaceService, PluginWorkspaceStorageUsage, SessionRecord, MAX_KV_ITEM_BYTES,
    MAX_KV_PLUGIN_BYTES, SESSION_TTL_SECS,
};

const STORAGE_KV: &str = "storage.kv";
const UI_WORKSPACE: &str = "ui.workspace";

impl PluginWorkspaceService {
    /// 校验 Provider 已在本工作区清单里声明，返回它声明的 `max_long_edge`。
    pub fn validate_capture_provider(
        &self,
        instance_id: &str,
        provider_id: &str,
    ) -> Result<u32, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "agent.capture")?;
        let plugin = self
            .registry
            .get(&session.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        plugin
            .manifest
            .contributions
            .as_ref()
            .map(|contributions| &contributions.workspaces)
            .unwrap_or(&plugin.manifest.workspaces)
            .iter()
            .find(|workspace| workspace.id == session.workspace_id)
            .and_then(|workspace| {
                workspace
                    .capture_providers
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .find(|provider| provider.id == provider_id)
                    .map(|provider| provider.max_long_edge)
            })
            .ok_or(PluginWorkspaceError::PermissionDenied)
    }

    pub fn runtime_plugin_id(&self, instance_id: &str) -> Result<String, PluginWorkspaceError> {
        self.authorized_session(instance_id, "runtime.ai")
            .map(|session| session.plugin_id)
    }

    pub fn kv_get(
        &self,
        request: &PluginWorkspaceKvRequest,
    ) -> Result<Option<String>, PluginWorkspaceError> {
        validate_kv_key(&request.key)?;
        let session =
            self.authorized_method_session(&request.instance_id, methods::STORAGE_GET, STORAGE_KV)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        conn.query_row(
            "SELECT value_json FROM plugin_kv WHERE plugin_id=?1 AND workspace_id=?2 AND key=?3",
            rusqlite::params![session.plugin_id, session.workspace_id, request.key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|_| PluginWorkspaceError::Storage)
    }

    pub fn kv_set(
        &self,
        request: &PluginWorkspaceKvSetRequest,
    ) -> Result<(), PluginWorkspaceError> {
        validate_kv_key(&request.key)?;
        let session =
            self.authorized_method_session(&request.instance_id, methods::STORAGE_SET, STORAGE_KV)?;
        let _: serde_json::Value = serde_json::from_str(&request.value_json)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        self.put_kv(
            &session.plugin_id,
            &session.workspace_id,
            &request.key,
            &request.value_json,
        )
    }

    /// 写一项 KV（界面与 Worker 共用）。`scope_id` 是界面 workspace id 或 Worker 作用域；
    /// 单项上限按项算，总配额按插件算（两种作用域合计）。调用方已校验键名和 JSON。
    pub(super) fn put_kv(
        &self,
        plugin_id: &str,
        scope_id: &str,
        key: &str,
        value_json: &str,
    ) -> Result<(), PluginWorkspaceError> {
        if value_json.len() > MAX_KV_ITEM_BYTES {
            return Err(PluginWorkspaceError::KvItemTooLarge {
                key: key.to_owned(),
                actual_bytes: value_json.len() as u64,
                limit_bytes: MAX_KV_ITEM_BYTES as u64,
            });
        }
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        // 配额判断与写入同在 IMMEDIATE 写锁内：并发写同一插件时后来者看到前者已提交的用量，
        // 不会两边都按旧用量放行而合计超额；锁争用时整体重做。
        immediate_with_retry_as(
            &conn,
            |tx| {
                let existing: i64 = tx
                    .query_row(
                        "SELECT COALESCE(SUM(size_bytes),0) FROM plugin_kv WHERE plugin_id=?1",
                        [plugin_id],
                        |row| row.get(0),
                    )
                    .map_err(|_| PluginWorkspaceError::Storage)?;
                let previous: i64 = tx
                    .query_row(
                        "SELECT size_bytes FROM plugin_kv \
                         WHERE plugin_id=?1 AND workspace_id=?2 AND key=?3",
                        rusqlite::params![plugin_id, scope_id, key],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|_| PluginWorkspaceError::Storage)?
                    .unwrap_or(0);
                let projected = existing - previous + value_json.len() as i64;
                if projected > MAX_KV_PLUGIN_BYTES {
                    return Err(PluginWorkspaceError::KvTotalQuotaExceeded {
                        key: key.to_owned(),
                        used_bytes: existing as u64,
                        actual_bytes: value_json.len() as u64,
                        projected_bytes: projected as u64,
                        limit_bytes: MAX_KV_PLUGIN_BYTES as u64,
                    });
                }
                let size_bytes = value_json.len() as i64;
                tx.execute(
                    "INSERT INTO plugin_kv(plugin_id,workspace_id,key,value_json,size_bytes,updated_at) \
                     VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(plugin_id,workspace_id,key) DO UPDATE SET \
                     value_json=excluded.value_json,size_bytes=excluded.size_bytes,updated_at=excluded.updated_at",
                    rusqlite::params![
                        plugin_id,
                        scope_id,
                        key,
                        value_json,
                        size_bytes,
                        chrono::Utc::now().timestamp()
                    ],
                )
                .map(|_| ())
                .map_err(|_| PluginWorkspaceError::Storage)
            },
            |_| PluginWorkspaceError::Storage,
        )
    }

    pub fn kv_delete(
        &self,
        request: &PluginWorkspaceKvRequest,
    ) -> Result<(), PluginWorkspaceError> {
        validate_kv_key(&request.key)?;
        let session = self.authorized_method_session(
            &request.instance_id,
            methods::STORAGE_DELETE,
            STORAGE_KV,
        )?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        conn.execute(
            "DELETE FROM plugin_kv WHERE plugin_id=?1 AND workspace_id=?2 AND key=?3",
            rusqlite::params![session.plugin_id, session.workspace_id, request.key],
        )
        .map_err(|_| PluginWorkspaceError::Storage)?;
        Ok(())
    }

    pub fn storage_usage(
        &self,
        instance_id: &str,
    ) -> Result<PluginWorkspaceStorageUsage, PluginWorkspaceError> {
        let session =
            self.authorized_method_session(instance_id, methods::STORAGE_USAGE, UI_WORKSPACE)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let kv_used_bytes = conn
            .query_row(
                "SELECT COALESCE(SUM(size_bytes),0) FROM plugin_kv WHERE plugin_id=?1",
                [&session.plugin_id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let blob_used_bytes = self.blob_used_bytes(&session.plugin_id)?;
        let (blob_item_limit_bytes, blob_total_limit_bytes) = self.blob_limits();
        Ok(PluginWorkspaceStorageUsage {
            kv_used_bytes: kv_used_bytes as u64,
            kv_total_limit_bytes: MAX_KV_PLUGIN_BYTES as u64,
            kv_item_limit_bytes: MAX_KV_ITEM_BYTES as u64,
            blob_used_bytes: blob_used_bytes as u64,
            blob_total_limit_bytes: blob_total_limit_bytes as u64,
            blob_item_limit_bytes,
        })
    }

    pub(super) fn authorized_session(
        &self,
        instance_id: &str,
        capability: &str,
    ) -> Result<SessionRecord, PluginWorkspaceError> {
        let now = chrono::Utc::now().timestamp();
        let session = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .values()
            .find(|record| {
                record.instance_id == instance_id
                    && record.scope_user_hash == self.scope_user_hash()
            })
            .cloned()
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if super::surface_capability::surface_denies(&session.surface_kind, capability) {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        // 预览会话不读注册表与授权表，只认宿主内存登记（判定见 `preview_surface`）。
        if session.preview_source.is_some() {
            return self.authorize_preview_session(session, capability, now);
        }
        let plugin = self
            .registry
            .get(&session.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| plugin.status == "enabled" && plugin.version == session.version)
            .ok_or(PluginWorkspaceError::Disabled)?;
        if !plugin.manifest.has_capability(capability)
            || !self
                .registry
                .workspace_permission_granted(&session.plugin_id, &session.workspace_id, capability)
                .map_err(|_| PluginWorkspaceError::Storage)?
        {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        // 普通 Workspace 的 instance_id 只用于定位 Surface；能力授权来自当前仍
        // enabled 的插件与 grant，不能因为一个 2 小时 iframe 凭证跨夜而整体失效。
        // 合法调用顺带滑动续期，避免已加载 iframe 在睡眠唤醒后被迫重建。
        if session.expires_at < now + SESSION_TTL_SECS / 2 {
            if let Ok(mut sessions) = self.sessions.write() {
                if let Some(record) = sessions
                    .values_mut()
                    .find(|record| record.instance_id == instance_id)
                {
                    record.expires_at = now + SESSION_TTL_SECS;
                }
            }
        }
        Ok(session)
    }
}

pub(super) fn validate_kv_key(key: &str) -> Result<(), PluginWorkspaceError> {
    if key.is_empty()
        || key.len() > 128
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        Err(PluginWorkspaceError::UnsafePath)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kv_key_scope_is_strict() {
        assert!(validate_kv_key("editor.draft-1").is_ok());
        assert!(validate_kv_key("../other-plugin").is_err());
        assert!(validate_kv_key("").is_err());
    }
}
