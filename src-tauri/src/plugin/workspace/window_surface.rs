//! 插件独立窗口的 surface 会话：沿用 workspace 的 entrypoint、token 与授权，
//! `surface_kind = "window"`。窗口里只放开 `agent.lite`、`agent.trigger`（Q459 契约 §1），
//! 其余 `agent.*` 照旧拒绝，规则见 `surface_capability`。

use super::surface_capability::surface_allows_window_calls;
use super::{
    ContextReadRate, PluginWorkspaceError, PluginWorkspaceService, SessionRecord, SESSION_TTL_SECS,
};

/// 插件窗口会话的 surface 种类（注入 SDK 的 `surfaceKind`）。
pub(super) const WINDOW_SURFACE_KIND: &str = "window";
/// 打开 workspace 的基础权限；窗口会话也要求该 workspace 已授予它。
const WORKSPACE_CAPABILITY: &str = "ui.workspace";

/// 窗口壳页挂 iframe 所需的会话信息。`url` 含 token，只回给该窗口自己的壳页。
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct PluginWindowSurfaceSession {
    pub instance_id: String,
    pub nonce: String,
    pub url: String,
    pub expires_at: i64,
}

impl PluginWorkspaceService {
    /// 为插件窗口签发会话。调用方已核对 `ui.window` 授权与窗口声明。
    pub fn open_window_surface(
        &self,
        plugin_id: &str,
        workspace_id: &str,
        plugin_ui_port: u16,
    ) -> Result<PluginWindowSurfaceSession, PluginWorkspaceError> {
        let plugin = self
            .registry
            .get(plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| plugin.status == "enabled")
            .ok_or(PluginWorkspaceError::Disabled)?;
        let workspace = plugin
            .manifest
            .effective_workspaces()
            .iter()
            .find(|workspace| workspace.id == workspace_id)
            .cloned()
            .ok_or(PluginWorkspaceError::NotFound)?;
        if !self
            .registry
            .workspace_permission_granted(plugin_id, workspace_id, WORKSPACE_CAPABILITY)
            .map_err(|_| PluginWorkspaceError::Storage)?
        {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        self.ensure_package_files(&plugin, &workspace.entrypoint)?;
        let token = uuid::Uuid::new_v4().simple().to_string();
        let instance_id = uuid::Uuid::new_v4().to_string();
        let nonce = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let now = chrono::Utc::now().timestamp();
        let expires_at = now + SESSION_TTL_SECS;
        let record = SessionRecord {
            scope_user_hash: self.scope_user_hash(),
            plugin_id: plugin.plugin_id.clone(),
            version: plugin.version.clone(),
            workspace_id: workspace.id.clone(),
            entrypoint: workspace.entrypoint.clone(),
            bridge_version: workspace.bridge_version.clone(),
            default_worker_id: workspace.worker.clone(),
            surface_kind: WINDOW_SURFACE_KIND.to_string(),
            host_theme: plugin.manifest.uses_host_theme(),
            instance_id: instance_id.clone(),
            token: token.clone(),
            nonce: nonce.clone(),
            expires_at,
            context: None,
            context_rate_window_started_at: now,
            context_rate_count: 0,
            context_read_rate: ContextReadRate::new(now),
            preview_source: None,
        };
        self.prune_expired();
        self.sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(token.clone(), record);
        let entry = workspace.entrypoint.trim_start_matches("payload/ui/");
        Ok(PluginWindowSurfaceSession {
            instance_id,
            nonce,
            url: format!(
                "http://127.0.0.1:{plugin_ui_port}{}/{token}/{entry}",
                crate::security::server::PLUGIN_UI_ASSET_PREFIX
            ),
            expires_at,
        })
    }

    /// 由 surface 实例反查插件：`window.open` 等跨窗口操作与 `surface.post_message` 据此确认发起方
    /// 属于哪个插件。不让发起这些操作的界面（示例卡查看浮层）报 `PermissionDenied`。
    pub fn session_plugin_id(&self, instance_id: &str) -> Result<String, PluginWorkspaceError> {
        let now = chrono::Utc::now().timestamp();
        let scope = self.scope_user_hash();
        let sessions = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = sessions
            .values()
            .find(|record| {
                record.instance_id == instance_id
                    && record.scope_user_hash == scope
                    && record.expires_at >= now
                    && record.preview_source.is_none()
            })
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if !surface_allows_window_calls(&record.surface_kind) {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        Ok(record.plugin_id.clone())
    }

    /// 窗口中继：按窗口自己的会话核出 `candidates` 里实际放行的能力（界面规则 + 授权表）。
    /// 单项没授权只是不列入；会话过期、插件停用照常报错；不是窗口会话、预览会话一律拒绝
    /// （Q459 契约第 10 节第 22 条）。
    pub fn window_relay_grants(
        &self,
        instance_id: &str,
        candidates: &[&str],
    ) -> Result<Vec<String>, PluginWorkspaceError> {
        let mut granted = Vec::new();
        for capability in candidates {
            match self.authorized_session(instance_id, capability) {
                Ok(session)
                    if session.surface_kind == WINDOW_SURFACE_KIND
                        && session.preview_source.is_none() =>
                {
                    granted.push((*capability).to_string());
                }
                Ok(_) => return Err(PluginWorkspaceError::PermissionDenied),
                Err(PluginWorkspaceError::PermissionDenied) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(granted)
    }
}

#[cfg(test)]
#[path = "window_relay_grants_tests.rs"]
mod relay_grants_tests;
