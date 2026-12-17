//! 插件编辑器 surface：一个文件一个会话。宿主读盘 → 写入插件 blob → 经 bridge 交给插件。
//!
//! 会话的 `workspace_id` 用编辑器声明的 workspace：blob 回吐路由、storage 授权都按它
//! 隔离，编辑器与同插件的侧栏 workspace 共用同一份私有存储与权限矩阵。

use super::blob_media::resolve_media_type;
use super::{
    ContextReadRate, EditorDocumentRecord, PluginEditorDocumentInput, PluginEditorError,
    PluginEditorOpenRequest, PluginEditorSession, PluginWorkspaceError, PluginWorkspaceService,
    SessionRecord, SESSION_TTL_SECS,
};
use crate::plugin::manifest::{PluginEditorContribution, PluginWorkspaceManifest};

pub(super) const EDITOR_SURFACE_KIND: &str = "editor";
const WORKSPACE_CAPABILITY: &str = "ui.workspace";
/// 编辑器读本会话文档 blob 所需的授权：与打开编辑器同一项。
pub(super) const EDITOR_DOCUMENT_READ_CAPABILITY: &str = WORKSPACE_CAPABILITY;
/// 魔数识别不出的文档按 UTF-8 文本声明；不是合法 UTF-8 就拒绝，不猜二进制格式。
const DOCUMENT_FALLBACK_MEDIA_TYPE: &str = "text/plain";
const PLUGIN_UI_ENTRY_PREFIX: &str = "payload/ui/";

/// 小写扩展名（不含点）；没有扩展名时返回空串。
pub fn document_extension(display_name: &str) -> String {
    std::path::Path::new(display_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default()
}

impl PluginWorkspaceService {
    /// 找到已启用插件里声明的编辑器及其 workspace，并校验 `ui.workspace` 授权。
    fn editor_target(
        &self,
        request: &PluginEditorOpenRequest,
    ) -> Result<
        (
            crate::plugin::registry::PluginRecord,
            PluginEditorContribution,
            PluginWorkspaceManifest,
        ),
        PluginEditorError,
    > {
        let plugin = self
            .registry
            .get(&request.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| {
                plugin.status == "enabled" && plugin.manifest.has_capability(WORKSPACE_CAPABILITY)
            })
            .ok_or(PluginEditorError::Unavailable)?;
        let editor = plugin
            .manifest
            .contributions
            .as_ref()
            .and_then(|value| {
                value
                    .editors
                    .iter()
                    .find(|item| item.id == request.editor_id)
            })
            .cloned()
            .ok_or(PluginEditorError::Unavailable)?;
        let workspace = plugin
            .manifest
            .effective_workspaces()
            .iter()
            .find(|workspace| workspace.id == editor.workspace)
            .cloned()
            .ok_or(PluginEditorError::Unavailable)?;
        if !self
            .registry
            .workspace_permission_granted(&plugin.plugin_id, &workspace.id, WORKSPACE_CAPABILITY)
            .map_err(|_| PluginWorkspaceError::Storage)?
        {
            return Err(PluginWorkspaceError::PermissionDenied.into());
        }
        Ok((plugin, editor, workspace))
    }

    /// 校验插件 / 编辑器 / 扩展名，不读盘；命令层先调它，避免为无效请求读文件。
    pub fn check_editor_open(
        &self,
        request: &PluginEditorOpenRequest,
        display_name: &str,
    ) -> Result<(), PluginEditorError> {
        let (_, editor, _) = self.editor_target(request)?;
        let extension = document_extension(display_name);
        if !editor.extensions.contains(&extension) {
            return Err(PluginEditorError::ExtensionNotDeclared);
        }
        Ok(())
    }

    pub fn open_editor_surface(
        &self,
        request: &PluginEditorOpenRequest,
        document: PluginEditorDocumentInput<'_>,
        plugin_ui_port: u16,
    ) -> Result<PluginEditorSession, PluginEditorError> {
        self.check_editor_open(request, document.display_name)?;
        let (plugin, editor, workspace) = self.editor_target(request)?;
        if document.bytes.is_empty() {
            return Err(PluginEditorError::DocumentUnsupported);
        }
        let item_limit = self.blob_item_limit();
        if document.bytes.len() as u64 > item_limit {
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: document.bytes.len() as u64,
                limit_bytes: item_limit,
            }
            .into());
        }
        let media_type = resolve_media_type(document.bytes, Some(DOCUMENT_FALLBACK_MEDIA_TYPE))
            .ok_or(PluginEditorError::DocumentUnsupported)?;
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
            surface_kind: EDITOR_SURFACE_KIND.to_string(),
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
        let blob = self.store_blob(
            &record,
            media_type,
            Some(document.display_name),
            document.bytes,
        )?;
        self.prune_expired();
        self.editor_documents
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(
                instance_id.clone(),
                EditorDocumentRecord {
                    plugin_id: plugin.plugin_id.clone(),
                    workspace_id: workspace.id.clone(),
                    blob_id: blob.blob_id.clone(),
                    path: document.path,
                    mode: editor.mode,
                    fingerprint: document.fingerprint,
                    pending: Vec::new(),
                },
            );
        self.sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(token.clone(), record);
        tracing::info!(
            event = "plugin_editor_opened",
            plugin_id = %plugin.plugin_id,
            editor_id = %editor.id,
            instance_id = %instance_id,
            "plugin editor lifecycle"
        );
        let entry = workspace
            .entrypoint
            .trim_start_matches(PLUGIN_UI_ENTRY_PREFIX);
        Ok(PluginEditorSession {
            plugin_id: plugin.plugin_id,
            editor_id: editor.id,
            workspace_id: workspace.id,
            instance_id,
            nonce,
            url: format!(
                "http://127.0.0.1:{plugin_ui_port}{}/{token}/{entry}",
                crate::security::server::PLUGIN_UI_ASSET_PREFIX
            ),
            bridge_version: workspace.bridge_version,
            title: editor.title,
            mode: editor.mode,
            document: blob,
            display_name: document.display_name.to_string(),
            expires_at,
        })
    }

    /// `blob_id` 是否就是该编辑器实例打开时由宿主写入的文档 blob。
    pub(super) fn is_editor_document_blob(&self, instance_id: &str, blob_id: &str) -> bool {
        self.editor_documents.read().is_ok_and(|documents| {
            documents
                .get(instance_id)
                .is_some_and(|record| record.blob_id == blob_id)
        })
    }

    /// `blob_id` 是否是任一编辑器实例当前的会话文档 blob。读锁中毒时无法确认，按「是」
    /// 返回：调用方据此拒绝访问，宁可误拒也不把归编辑器授权管的用户文档放出去。
    pub(super) fn is_any_editor_document_blob(&self, blob_id: &str) -> bool {
        match self.editor_documents.read() {
            Ok(documents) => documents.values().any(|record| record.blob_id == blob_id),
            Err(_) => true,
        }
    }

    /// 关闭编辑器会话时删掉宿主写入的文档 blob；非编辑器实例无操作。
    pub(super) fn release_editor_document(&self, instance_id: &str) {
        let Some(record) = self
            .editor_documents
            .write()
            .ok()
            .and_then(|mut documents| documents.remove(instance_id))
        else {
            return;
        };
        let Ok(conn) = crate::storage::db::open_user_db(&self.user_root()) else {
            return;
        };
        let _ = conn.execute(
            "DELETE FROM plugin_blob WHERE plugin_id=?1 AND workspace_id=?2 AND blob_id=?3",
            rusqlite::params![record.plugin_id, record.workspace_id, record.blob_id],
        );
        if let Ok(path) = crate::plugin::layout::plugin_blob_path(
            &self.blob_root(),
            &record.plugin_id,
            &record.blob_id,
        ) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
#[path = "editor_surface_tests.rs"]
mod tests;
