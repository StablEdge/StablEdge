//! Host 内部读取插件 blob；字节不经过 iframe Bridge。

use rusqlite::OptionalExtension;

use crate::plugin::layout;

use super::blob_media::resolve_media_type;
use super::blob_store::{is_worker_blob_scope, worker_blob_scope, WORKER_BLOB_SCOPE_PREFIX};
use super::editor_surface::EDITOR_DOCUMENT_READ_CAPABILITY;
use super::{
    PluginWorkerBlobRef, PluginWorkspaceBlobRef, PluginWorkspaceError, PluginWorkspaceService,
};

pub const MAX_WORKER_BLOB_READ_BYTES: u64 = 1024 * 1024;

impl PluginWorkspaceService {
    /// Host Service 写入 Blob 时同时绑定调用方插件，防止把一个插件的网络权限与
    /// 另一个插件的 Workspace 实例拼接使用。
    pub fn blob_import_bytes_for_plugin(
        &self,
        instance_id: &str,
        expected_plugin_id: Option<&str>,
        bytes: &[u8],
        filename: Option<&str>,
        declared_media_type: Option<&str>,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "storage.blob")?;
        if expected_plugin_id.is_some_and(|expected| expected != session.plugin_id) {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        if bytes.is_empty() {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let item_limit = self.blob_item_limit();
        if bytes.len() as u64 > item_limit {
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: bytes.len() as u64,
                limit_bytes: item_limit,
            });
        }
        let media_type = resolve_media_type(bytes, declared_media_type)
            .ok_or(PluginWorkspaceError::UnsafePath)?;
        self.store_blob(&session, media_type, filename, bytes)
    }

    pub fn blob_bytes_for_instance(
        &self,
        instance_id: &str,
        blob_id: &str,
    ) -> Result<(String, Vec<u8>), PluginWorkspaceError> {
        // 编辑器会话自己的文档 blob 是宿主写入的、随会话释放，插件经 `__blob` 地址本就能读；
        // 读它只需编辑器的 `ui.workspace` 授权，不要求插件另外申请 `storage.blob`。
        let capability = if self.is_editor_document_blob(instance_id, blob_id) {
            EDITOR_DOCUMENT_READ_CAPABILITY
        } else {
            "storage.blob"
        };
        let session = self.authorized_session(instance_id, capability)?;
        let path = layout::plugin_blob_path(&self.blob_root(), &session.plugin_id, blob_id)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let media_type: String = conn
            .query_row(
                "SELECT media_type FROM plugin_blob WHERE plugin_id=?1 AND workspace_id=?2 \
                 AND blob_id=?3",
                rusqlite::params![session.plugin_id, session.workspace_id, blob_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        let bytes = std::fs::read(path).map_err(|_| PluginWorkspaceError::NotFound)?;
        Ok((media_type, bytes))
    }

    pub fn blob_import_bytes_for_worker(
        &self,
        plugin_id: &str,
        worker_id: &str,
        bytes: &[u8],
        filename: Option<&str>,
        declared_media_type: Option<&str>,
    ) -> Result<PluginWorkerBlobRef, PluginWorkspaceError> {
        if bytes.is_empty() {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        if filename.is_some_and(|value| value.is_empty() || value.len() > 255) {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        let item_limit = self.blob_item_limit();
        if bytes.len() as u64 > item_limit {
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: bytes.len() as u64,
                limit_bytes: item_limit,
            });
        }
        let media_type = resolve_media_type(bytes, declared_media_type)
            .ok_or(PluginWorkspaceError::UnsafePath)?;
        self.store_worker_blob(plugin_id, worker_id, media_type, filename, bytes)
    }

    pub fn worker_blob_read(
        &self,
        plugin_id: &str,
        worker_id: &str,
        blob_id: &str,
        offset: u64,
        length: u64,
    ) -> Result<(Vec<u8>, bool), PluginWorkspaceError> {
        if length == 0 || length > MAX_WORKER_BLOB_READ_BYTES {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        // 主键是 (plugin_id, blob_id)：先限定本插件取行，再由宿主判断作用域是否对本 Worker 开放。
        let (scope_id, size) = conn
            .query_row(
                "SELECT workspace_id, size_bytes FROM plugin_blob
                 WHERE plugin_id=?1 AND blob_id=?2",
                rusqlite::params![plugin_id, blob_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?)),
            )
            .optional()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        if !self.worker_may_read_blob(worker_id, &scope_id, blob_id) {
            return Err(PluginWorkspaceError::NotFound);
        }
        let path = layout::plugin_blob_path(&self.blob_root(), plugin_id, blob_id)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let mut file = std::fs::File::open(path).map_err(|_| PluginWorkspaceError::NotFound)?;
        use std::io::{Read, Seek, SeekFrom};
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let remaining = size.saturating_sub(offset);
        let read_len = remaining.min(length) as usize;
        let mut bytes = vec![0; read_len];
        file.read_exact(&mut bytes)
            .map_err(|_| PluginWorkspaceError::Storage)?;
        Ok((bytes, offset.saturating_add(read_len as u64) >= size))
    }

    /// 只读放宽：本 Worker 自己的作用域可读，同插件其他 Worker 的不可读；界面 Workspace
    /// 存的可读（这样界面能把大对象存成 Blob 后只传 `blob_id`），但编辑器会话文档 blob
    /// 归编辑器的 `ui.workspace` 授权管，不随 `storage.blob` 开放。拒绝一律报 NotFound，
    /// 不透露 blob 是否存在。删除不走这里，仍只限本 Worker 作用域。
    fn worker_may_read_blob(&self, worker_id: &str, scope_id: &str, blob_id: &str) -> bool {
        if is_worker_blob_scope(scope_id) {
            return scope_id.strip_prefix(WORKER_BLOB_SCOPE_PREFIX) == Some(worker_id);
        }
        !self.is_any_editor_document_blob(blob_id)
    }

    pub fn worker_blob_delete(
        &self,
        plugin_id: &str,
        worker_id: &str,
        blob_id: &str,
    ) -> Result<(), PluginWorkspaceError> {
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let removed = conn
            .execute(
                "DELETE FROM plugin_blob
                 WHERE plugin_id=?1 AND workspace_id=?2 AND blob_id=?3",
                rusqlite::params![plugin_id, worker_blob_scope(worker_id), blob_id],
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        if removed != 1 {
            return Err(PluginWorkspaceError::NotFound);
        }
        let path = layout::plugin_blob_path(&self.blob_root(), plugin_id, blob_id)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let _ = std::fs::remove_file(path);
        Ok(())
    }
}

#[cfg(test)]
mod worker_tests {
    use super::*;

    pub(super) fn service() -> (tempfile::TempDir, PluginWorkspaceService) {
        let root = tempfile::tempdir().expect("root");
        let conn = crate::storage::db::open_user_db(root.path()).expect("db");
        conn.execute(
            "INSERT INTO plugin_registry (
                 plugin_id, version, source, status, manifest_json, package_hash,
                 signature, permissions_json, installed_at, updated_at
             ) VALUES ('example.plugin', '1.0.0', 'test', 'enabled', '{}', '', '', '[]', 1, 1)",
            [],
        )
        .expect("registry");
        let service = PluginWorkspaceService::new(
            root.path().join("plugin"),
            root.path().join("plugindata"),
            root.path().to_path_buf(),
        );
        (root, service)
    }

    #[test]
    fn worker_blob_is_chunk_readable_and_scoped_to_its_worker() {
        let (_root, service) = service();
        let blob = service
            .blob_import_bytes_for_worker(
                "example.plugin",
                "sync",
                b"large worker response",
                Some("response.txt"),
                Some("text/plain"),
            )
            .expect("import");
        let (first, eof) = service
            .worker_blob_read("example.plugin", "sync", &blob.blob_id, 0, 5)
            .expect("read first chunk");
        assert_eq!(first, b"large");
        assert!(!eof);
        assert!(matches!(
            service.worker_blob_read("example.plugin", "other", &blob.blob_id, 0, 5),
            Err(PluginWorkspaceError::NotFound)
        ));
        service
            .worker_blob_delete("example.plugin", "sync", &blob.blob_id)
            .expect("delete");
        assert!(matches!(
            service.worker_blob_read("example.plugin", "sync", &blob.blob_id, 0, 5),
            Err(PluginWorkspaceError::NotFound)
        ));
    }

    #[test]
    fn worker_blob_rejects_scriptable_media() {
        let (_root, service) = service();
        assert!(matches!(
            service.blob_import_bytes_for_worker(
                "example.plugin",
                "sync",
                b"<script>alert(1)</script>",
                Some("response.html"),
                Some("text/html"),
            ),
            Err(PluginWorkspaceError::UnsafePath)
        ));
    }

    #[test]
    fn worker_blob_accepts_response_above_legacy_inline_limit() {
        let (_root, service) = service();
        let mut bytes = vec![0u8; 20 * 1024 * 1024 + 1];
        bytes[..4].copy_from_slice(b"PK\x03\x04");
        let blob = service
            .blob_import_bytes_for_worker(
                "example.plugin",
                "sync",
                &bytes,
                Some("large.zip"),
                Some("application/zip"),
            )
            .expect("large blob");
        assert_eq!(blob.size_bytes, bytes.len() as u64);
        service
            .worker_blob_delete("example.plugin", "sync", &blob.blob_id)
            .expect("delete");
    }
}

#[cfg(test)]
#[path = "blob_host_scope_tests.rs"]
mod scope_tests;
