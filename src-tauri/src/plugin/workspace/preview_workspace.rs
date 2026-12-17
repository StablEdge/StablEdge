use std::path::PathBuf;
use std::sync::Arc;

use super::{
    ContextReadRate, PluginWorkspaceError, PluginWorkspaceService, PluginWorkspaceSession,
    PreviewAssetSource, PreviewBinding, SessionRecord, SESSION_TTL_SECS,
};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;

impl PluginWorkspaceService {
    /// 当前账号的插件数据根，与 Blob 落盘位置同源。
    /// 预览登记创建时记下它，清理时不再重算。
    pub(crate) fn preview_data_root(&self) -> PathBuf {
        self.blob_root()
    }

    /// 预览会话一律以保留 id 签发：按 plugin_id 查注册表、授权表、会话的入口
    /// 都对不上同名的正式插件，预览既借不到它的能力，也读写不到它的数据。
    pub(crate) fn open_preview(
        &self,
        manifest: &PluginManifest,
        preview_root: PathBuf,
        binding: Arc<PreviewBinding>,
        plugin_ui_port: u16,
    ) -> Result<PluginWorkspaceSession, PluginWorkspaceError> {
        if !manifest.has_capability("ui.workspace") {
            return Err(PluginWorkspaceError::Disabled);
        }
        let workspace = manifest
            .effective_workspaces()
            .first()
            .ok_or(PluginWorkspaceError::NotFound)?;
        let placement = workspace
            .allowed_placements
            .first()
            .cloned()
            .ok_or(PluginWorkspaceError::PlacementDenied)?;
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
            plugin_id: STUDIO_PREVIEW_PLUGIN_ID.to_string(),
            version: manifest.version.clone(),
            workspace_id: workspace.id.clone(),
            entrypoint: workspace.entrypoint.clone(),
            bridge_version: workspace.bridge_version.clone(),
            default_worker_id: None,
            surface_kind: super::surface_capability::STUDIO_PREVIEW_SURFACE_KIND.to_string(),
            host_theme: manifest.uses_host_theme(),
            instance_id: instance_id.clone(),
            token: token.clone(),
            nonce: nonce.clone(),
            expires_at,
            context: None,
            context_rate_window_started_at: now,
            context_rate_count: 0,
            context_read_rate: ContextReadRate::new(now),
            preview_source: Some(PreviewAssetSource {
                root: preview_root,
                files: manifest.files.clone(),
                binding,
            }),
        };
        self.prune_expired();
        self.sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(token.clone(), record);
        let entry = workspace.entrypoint.trim_start_matches("payload/ui/");
        Ok(PluginWorkspaceSession {
            plugin_id: STUDIO_PREVIEW_PLUGIN_ID.to_string(),
            workspace_id: workspace.id.clone(),
            instance_id,
            nonce,
            placement,
            title: format!("{} · Studio Preview", workspace.title),
            url: format!(
                "http://127.0.0.1:{plugin_ui_port}{}/{token}/{entry}",
                crate::security::server::PLUGIN_UI_ASSET_PREFIX
            ),
            expires_at,
        })
    }
}
