use super::{
    ContextReadRate, PluginWorkspaceDescriptor, PluginWorkspaceError, PluginWorkspaceHostAction,
    PluginWorkspaceOpenRequest, PluginWorkspaceService, PluginWorkspaceSession, SessionRecord,
    MAX_BRIDGE_MESSAGE_BYTES, SESSION_TTL_SECS,
};
use crate::plugin::manifest::PluginWorkspacePlacement;

/// `invoke_action` / `emit` 事件名的字节上限（与 workspace-bridge 文档一致）。
pub(super) const MAX_ACTION_EVENT_BYTES: usize = 80;

impl PluginWorkspaceService {
    pub fn list(&self) -> Result<Vec<PluginWorkspaceDescriptor>, PluginWorkspaceError> {
        let plugins = self
            .registry
            .list()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        Ok(plugins
            .into_iter()
            .filter(|plugin| {
                plugin.status == "enabled" && plugin.manifest.has_capability("ui.workspace")
            })
            .flat_map(|plugin| {
                plugin
                    .manifest
                    .effective_workspaces()
                    .to_vec()
                    .into_iter()
                    .map(move |workspace| PluginWorkspaceDescriptor {
                        plugin_id: plugin.plugin_id.clone(),
                        plugin_name: plugin.manifest.name.clone(),
                        workspace,
                    })
            })
            .collect())
    }

    pub fn request_open(
        &self,
        plugin_id: &str,
        workspace_id: &str,
        placement: PluginWorkspacePlacement,
        thread_id: Option<String>,
    ) -> Result<(), PluginWorkspaceError> {
        let descriptor = self
            .list()?
            .into_iter()
            .find(|item| item.plugin_id == plugin_id && item.workspace.id == workspace_id)
            .ok_or(PluginWorkspaceError::NotFound)?;
        if !descriptor.workspace.allowed_placements.contains(&placement) {
            return Err(PluginWorkspaceError::PlacementDenied);
        }
        self.emit(PluginWorkspaceHostAction {
            action: "open".to_string(),
            instance_id: None,
            plugin_id: Some(plugin_id.to_string()),
            workspace_id: Some(workspace_id.to_string()),
            placement: Some(placement),
            thread_id,
            event: None,
            payload: None,
        })
    }

    pub fn request_close(&self) -> Result<(), PluginWorkspaceError> {
        self.emit(PluginWorkspaceHostAction {
            action: "close".to_string(),
            thread_id: None,
            instance_id: None,
            plugin_id: None,
            workspace_id: None,
            placement: None,
            event: None,
            payload: None,
        })
    }

    pub fn request_emit(
        &self,
        plugin_id: &str,
        workspace_id: &str,
        event: &str,
        payload: serde_json::Value,
        instance_id: Option<&str>,
    ) -> Result<(), PluginWorkspaceError> {
        if event.is_empty() || event.len() > MAX_ACTION_EVENT_BYTES {
            return Err(PluginWorkspaceError::ActionEventInvalid {
                actual_bytes: event.len() as u64,
                limit_bytes: MAX_ACTION_EVENT_BYTES as u64,
            });
        }
        let encoded = serde_json::to_vec(&payload).map_err(|_| PluginWorkspaceError::UnsafePath)?;
        if encoded.len() > MAX_BRIDGE_MESSAGE_BYTES {
            return Err(PluginWorkspaceError::ActionPayloadTooLarge {
                actual_bytes: encoded.len() as u64,
                limit_bytes: MAX_BRIDGE_MESSAGE_BYTES as u64,
            });
        }
        let plugin = self
            .registry
            .get(plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| plugin.status == "enabled")
            .ok_or(PluginWorkspaceError::Disabled)?;
        if !plugin.manifest.has_capability("agent.events")
            || !plugin
                .manifest
                .effective_workspaces()
                .iter()
                .any(|workspace| workspace.id == workspace_id)
            || !self
                .registry
                .workspace_permission_granted(plugin_id, workspace_id, "agent.events")
                .map_err(|_| PluginWorkspaceError::Storage)?
        {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        self.emit(PluginWorkspaceHostAction {
            action: "emit".to_string(),
            instance_id: instance_id.map(str::to_string),
            plugin_id: Some(plugin_id.to_string()),
            workspace_id: Some(workspace_id.to_string()),
            placement: None,
            event: Some(event.to_string()),
            thread_id: None,
            payload: Some(payload),
        })
    }

    pub fn open(
        &self,
        request: PluginWorkspaceOpenRequest,
        plugin_ui_port: u16,
    ) -> Result<PluginWorkspaceSession, PluginWorkspaceError> {
        let plugin = self
            .registry
            .get(&request.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        if plugin.status != "enabled" || !plugin.manifest.has_capability("ui.workspace") {
            return Err(PluginWorkspaceError::Disabled);
        }
        let workspace = plugin
            .manifest
            .effective_workspaces()
            .iter()
            .find(|workspace| workspace.id == request.workspace_id)
            .ok_or(PluginWorkspaceError::NotFound)?;
        if !self
            .registry
            .workspace_permission_granted(&plugin.plugin_id, &workspace.id, "ui.workspace")
            .map_err(|_| PluginWorkspaceError::Storage)?
        {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        if !workspace.allowed_placements.contains(&request.placement) {
            return Err(PluginWorkspaceError::PlacementDenied);
        }
        self.ensure_package_files(&plugin, &workspace.entrypoint)?;
        let token = uuid::Uuid::new_v4().simple().to_string();
        let instance_id = uuid::Uuid::new_v4().to_string();
        let nonce = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let expires_at = chrono::Utc::now().timestamp() + SESSION_TTL_SECS;
        let record = SessionRecord {
            scope_user_hash: self.scope_user_hash(),
            plugin_id: plugin.plugin_id.clone(),
            version: plugin.version,
            workspace_id: workspace.id.clone(),
            entrypoint: workspace.entrypoint.clone(),
            bridge_version: workspace.bridge_version.clone(),
            default_worker_id: workspace.worker.clone(),
            surface_kind: super::surface_capability::WORKSPACE_SURFACE_KIND.to_string(),
            host_theme: plugin.manifest.uses_host_theme(),
            instance_id: instance_id.clone(),
            token: token.clone(),
            nonce: nonce.clone(),
            expires_at,
            context: None,
            context_rate_window_started_at: chrono::Utc::now().timestamp(),
            context_rate_count: 0,
            context_read_rate: ContextReadRate::new(chrono::Utc::now().timestamp()),
            preview_source: None,
        };
        self.prune_expired();
        self.sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(token.clone(), record);
        tracing::info!(
            event = "plugin_workspace_opened",
            plugin_id = %plugin.plugin_id,
            workspace_id = %workspace.id,
            instance_id = %instance_id,
            "plugin workspace lifecycle"
        );
        let entry = workspace.entrypoint.trim_start_matches("payload/ui/");
        Ok(PluginWorkspaceSession {
            plugin_id: plugin.plugin_id,
            workspace_id: workspace.id.clone(),
            instance_id,
            nonce,
            placement: request.placement,
            title: workspace.title.clone(),
            url: format!(
                "http://127.0.0.1:{plugin_ui_port}{}/{token}/{entry}",
                crate::security::server::PLUGIN_UI_ASSET_PREFIX
            ),
            expires_at,
        })
    }

    pub fn close(&self, instance_id: &str) {
        if let Ok(mut sessions) = self.sessions.write() {
            sessions.retain(|_, record| {
                let keep = record.instance_id != instance_id;
                if !keep {
                    tracing::info!(
                        event = "plugin_workspace_closed",
                        plugin_id = %record.plugin_id,
                        workspace_id = %record.workspace_id,
                        instance_id = %instance_id,
                        "plugin workspace lifecycle"
                    );
                }
                keep
            });
        }
        self.release_editor_document(instance_id);
    }

    pub fn revoke_plugin(&self, plugin_id: &str) {
        let mut revoked_instances = Vec::new();
        if let Ok(mut sessions) = self.sessions.write() {
            sessions.retain(|_, record| {
                let keep = record.plugin_id != plugin_id;
                if !keep {
                    revoked_instances.push(record.instance_id.clone());
                }
                keep
            });
        }
        let revoked = !revoked_instances.is_empty();
        for instance_id in revoked_instances {
            self.release_editor_document(&instance_id);
        }
        if revoked {
            let _ = self.request_close();
        }
    }

    /// Drop expired UI surface sessions and abandoned in-memory uploads.
    ///
    /// Called on normal access and eagerly after the host wakes from sleep so stale bearer
    /// tokens cannot remain usable until the next workspace request.
    pub fn prune_expired(&self) -> (usize, usize) {
        let now = chrono::Utc::now().timestamp();
        let mut removed_sessions = 0;
        let mut expired_instances = Vec::new();
        if let Ok(mut sessions) = self.sessions.write() {
            let before = sessions.len();
            sessions.retain(|_, record| {
                let keep = record.expires_at >= now;
                if !keep {
                    expired_instances.push(record.instance_id.clone());
                }
                keep
            });
            removed_sessions = before.saturating_sub(sessions.len());
        }
        for instance_id in expired_instances {
            self.release_editor_document(&instance_id);
        }
        let mut removed_uploads = 0;
        if let Ok(mut uploads) = self.uploads.write() {
            let before = uploads.len();
            uploads.retain(|_, record| record.expires_at >= now);
            removed_uploads = before.saturating_sub(uploads.len());
        }
        (removed_sessions, removed_uploads)
    }

    fn emit(&self, action: PluginWorkspaceHostAction) -> Result<(), PluginWorkspaceError> {
        let emitter = self
            .emitter
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .clone()
            .ok_or(PluginWorkspaceError::NotFound)?;
        emitter(action);
        Ok(())
    }
}

#[cfg(test)]
#[path = "lifecycle_limit_tests.rs"]
mod limit_tests;
