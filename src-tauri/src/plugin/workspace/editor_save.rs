//! 插件编辑器写回（E4b）：`editor.save_document` 分片暂存，最后一片时校验后原子写盘。
//!
//! 安全约束（全部在宿主侧）：
//! - 写回目标只取 `EditorDocumentRecord.path`，插件无法指定路径；
//! - 需要编辑器 `mode=readwrite` **且**本 workspace 已授予 `editor.write_document`；
//! - 落盘前用 fs_guard 重新校验绑定路径（用户可能已收紧访问范围）；
//! - 打开后文件被别处改过（大小 / 修改时间 / sha256 任一不同）则拒绝覆盖。

use base64::Engine;

use super::editor_surface::EDITOR_SURFACE_KIND;
use super::{
    PluginEditorError, PluginEditorSaveRequest, PluginEditorSaveResult, PluginWorkspaceError,
    PluginWorkspaceService,
};
use crate::plugin::editor::write::write_back;
use crate::plugin::manifest::PluginEditorMode;
use crate::plugin::registry_permissions::PERMISSION_EDITOR_WRITE_DOCUMENT;
use crate::security::FileSecurityGuard;

impl PluginWorkspaceService {
    pub fn save_editor_chunk(
        &self,
        request: &PluginEditorSaveRequest,
        guard: &FileSecurityGuard,
    ) -> Result<PluginEditorSaveResult, PluginEditorError> {
        let session = self
            .authorized_session(&request.instance_id, PERMISSION_EDITOR_WRITE_DOCUMENT)
            .map_err(|error| match error {
                PluginWorkspaceError::PermissionDenied => PluginEditorError::WriteDenied,
                other => other.into(),
            })?;
        if session.surface_kind != EDITOR_SURFACE_KIND {
            return Err(PluginEditorError::WriteDenied);
        }
        let chunk = base64::engine::general_purpose::STANDARD
            .decode(request.chunk_base64.as_bytes())
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let item_limit = self.blob_item_limit();
        let mut documents = self
            .editor_documents
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = documents
            .get_mut(&request.instance_id)
            .filter(|record| record.plugin_id == session.plugin_id)
            .ok_or(PluginEditorError::WriteDenied)?;
        if record.mode != PluginEditorMode::Readwrite {
            return Err(PluginEditorError::WriteDenied);
        }
        let total = record.pending.len() as u64 + chunk.len() as u64;
        if total > item_limit {
            record.pending.clear();
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: total,
                limit_bytes: item_limit,
            }
            .into());
        }
        record.pending.extend_from_slice(&chunk);
        if !request.last {
            return Ok(PluginEditorSaveResult {
                saved: false,
                size_bytes: total,
            });
        }
        let bytes = std::mem::take(&mut record.pending);
        let bound = record.path.to_str().ok_or(PluginEditorError::PathDenied)?;
        let revalidated = guard
            .validate_path(bound)
            .map_err(|_| PluginEditorError::PathDenied)?;
        if revalidated != record.path {
            return Err(PluginEditorError::PathDenied);
        }
        // 持锁写盘：同一实例的并发保存必须串行，否则两次都会通过指纹比对。
        record.fingerprint = write_back(&record.path, &record.fingerprint, &bytes)?;
        tracing::info!(
            event = "plugin_editor_saved",
            plugin_id = %record.plugin_id,
            instance_id = %request.instance_id,
            size_bytes = bytes.len(),
            "plugin editor lifecycle"
        );
        Ok(PluginEditorSaveResult {
            saved: true,
            size_bytes: bytes.len() as u64,
        })
    }

    /// 写盘成功后返回绑定路径，供命令层记最近编辑；不下发插件。
    pub fn editor_document_path(&self, instance_id: &str) -> Option<std::path::PathBuf> {
        self.editor_documents
            .read()
            .ok()?
            .get(instance_id)
            .map(|record| record.path.clone())
    }
}

#[cfg(test)]
#[path = "editor_save_tests.rs"]
mod tests;
