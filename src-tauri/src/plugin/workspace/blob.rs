//! Workspace 私有二进制存储：元数据进 `plugin_blob`，字节落 `{plugindata}/{id}/blobs/`。
//!
//! 上传分片走内存暂存（`uploads`），只有 `blob_commit` 才会落盘并写库。这样中途
//! 掉线的上传不会留下半截文件，也不用为「写了一半的 blob」设计恢复逻辑。

use base64::Engine;
use rusqlite::OptionalExtension;

use crate::plugin::layout;

use super::blob_media::{resolve_media_type, ALLOWED_MEDIA_TYPES};
use super::blob_store::blob_src;
use super::{
    PluginWorkspaceBlobBeginRequest, PluginWorkspaceBlobChunkRequest, PluginWorkspaceBlobRef,
    PluginWorkspaceBlobRequest, PluginWorkspaceBlobUploadRequest, PluginWorkspaceError,
    PluginWorkspaceService, UploadRecord, MAX_UPLOADS_PER_INSTANCE, UPLOAD_TTL_SECS,
};

impl PluginWorkspaceService {
    pub fn blob_begin(
        &self,
        request: &PluginWorkspaceBlobBeginRequest,
    ) -> Result<String, PluginWorkspaceError> {
        let session = self.authorized_session(&request.instance_id, "storage.blob")?;
        if !ALLOWED_MEDIA_TYPES.contains(&request.media_type.as_str()) {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        if request.total_bytes == 0 {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let (item_limit, total_limit) = self.blob_limits();
        if request.total_bytes > item_limit {
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: request.total_bytes,
                limit_bytes: item_limit,
            });
        }
        if let Some(name) = &request.filename {
            if name.len() > 255 {
                return Err(PluginWorkspaceError::UnsafePath);
            }
        }
        // 声明的大小就已经放不下时立刻回绝，别让插件白传几 MB 再失败。
        let used = self.blob_used_bytes(&session.plugin_id)?;
        let projected = used + request.total_bytes as i64;
        if projected > total_limit {
            return Err(PluginWorkspaceError::BlobTotalQuotaExceeded {
                used_bytes: used as u64,
                actual_bytes: request.total_bytes,
                projected_bytes: projected as u64,
                limit_bytes: total_limit as u64,
            });
        }

        let now = chrono::Utc::now().timestamp();
        let upload_id = uuid::Uuid::new_v4().simple().to_string();
        let mut uploads = self
            .uploads
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        uploads.retain(|_, record| record.expires_at >= now);
        let live = uploads
            .values()
            .filter(|record| record.instance_id == request.instance_id)
            .count();
        if live >= MAX_UPLOADS_PER_INSTANCE {
            return Err(PluginWorkspaceError::RateLimited);
        }
        uploads.insert(
            upload_id.clone(),
            UploadRecord {
                instance_id: request.instance_id.clone(),
                plugin_id: session.plugin_id.clone(),
                workspace_id: session.workspace_id.clone(),
                media_type: request.media_type.clone(),
                filename: request.filename.clone(),
                declared_bytes: request.total_bytes,
                buffer: Vec::with_capacity(request.total_bytes.min(1024 * 1024) as usize),
                expires_at: now + UPLOAD_TTL_SECS,
            },
        );
        Ok(upload_id)
    }

    pub fn blob_chunk(
        &self,
        request: &PluginWorkspaceBlobChunkRequest,
    ) -> Result<u64, PluginWorkspaceError> {
        self.authorized_session(&request.instance_id, "storage.blob")?;
        let chunk = base64::engine::general_purpose::STANDARD
            .decode(request.data_base64.as_bytes())
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let now = chrono::Utc::now().timestamp();
        let mut uploads = self
            .uploads
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let record = uploads
            .get_mut(&request.upload_id)
            .filter(|record| record.instance_id == request.instance_id)
            .filter(|record| record.expires_at >= now)
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        // 超出 begin 时声明的大小直接判失败：配额是按声明值预留的，允许超出
        // 就等于绕过 begin 的配额检查。
        if record.buffer.len() as u64 + chunk.len() as u64 > record.declared_bytes {
            return Err(PluginWorkspaceError::BlobItemTooLarge {
                actual_bytes: record.buffer.len() as u64 + chunk.len() as u64,
                limit_bytes: record.declared_bytes,
            });
        }
        record.buffer.extend_from_slice(&chunk);
        Ok(record.buffer.len() as u64)
    }

    pub fn blob_abort(
        &self,
        request: &PluginWorkspaceBlobUploadRequest,
    ) -> Result<(), PluginWorkspaceError> {
        self.authorized_session(&request.instance_id, "storage.blob")?;
        self.uploads
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .retain(|id, record| {
                !(id == &request.upload_id && record.instance_id == request.instance_id)
            });
        Ok(())
    }

    pub fn blob_commit(
        &self,
        request: &PluginWorkspaceBlobUploadRequest,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        let session = self.authorized_session(&request.instance_id, "storage.blob")?;
        let now = chrono::Utc::now().timestamp();
        let record = {
            let mut uploads = self
                .uploads
                .write()
                .map_err(|_| PluginWorkspaceError::Storage)?;
            match uploads.get(&request.upload_id) {
                Some(found)
                    if found.instance_id == request.instance_id && found.expires_at >= now =>
                {
                    uploads.remove(&request.upload_id).expect("just matched")
                }
                _ => return Err(PluginWorkspaceError::SessionExpired),
            }
        };
        // 会话在上传途中被换掉（插件重开、版本变更）时，instance_id 可能复用而
        // 归属已经变了。落盘前比一次，避免把字节写进另一个插件的目录。
        if record.plugin_id != session.plugin_id || record.workspace_id != session.workspace_id {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        if record.buffer.is_empty() {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        // 声明的 media_type 会成为回吐时的 Content-Type，必须和真实字节对得上，
        // 否则插件可以借宿主同源吐出任意类型的内容。
        if resolve_media_type(&record.buffer, Some(record.media_type.as_str()))
            != Some(record.media_type.as_str())
        {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        self.store_blob(
            &session,
            &record.media_type,
            record.filename.as_deref(),
            &record.buffer,
        )
    }

    pub fn blob_delete(
        &self,
        request: &PluginWorkspaceBlobRequest,
    ) -> Result<(), PluginWorkspaceError> {
        let session = self.authorized_session(&request.instance_id, "storage.blob")?;
        let path =
            layout::plugin_blob_path(&self.blob_root(), &session.plugin_id, &request.blob_id)
                .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        conn.execute(
            "DELETE FROM plugin_blob WHERE plugin_id=?1 AND workspace_id=?2 AND blob_id=?3",
            rusqlite::params![session.plugin_id, session.workspace_id, request.blob_id],
        )
        .map_err(|_| PluginWorkspaceError::Storage)?;
        // 行先删，文件后删。反过来的话删文件成功、删行失败会留下「有行无文件」，
        // 取图会一直 404；现在最坏只是留个孤儿文件，由 sweep 收走。
        let _ = std::fs::remove_file(path);
        Ok(())
    }

    pub fn blob_list(
        &self,
        instance_id: &str,
    ) -> Result<Vec<PluginWorkspaceBlobRef>, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "storage.blob")?;
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let mut statement = conn
            .prepare(
                "SELECT blob_id, media_type, size_bytes, filename, created_at FROM plugin_blob \
                 WHERE plugin_id=?1 AND workspace_id=?2 ORDER BY created_at DESC",
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let rows = statement
            .query_map(
                rusqlite::params![session.plugin_id, session.workspace_id],
                |row| {
                    let blob_id: String = row.get(0)?;
                    Ok(PluginWorkspaceBlobRef {
                        src: blob_src(&session.token, &blob_id),
                        blob_id,
                        media_type: row.get(1)?,
                        size_bytes: row.get::<_, i64>(2)? as u64,
                        filename: row.get(3)?,
                        created_at: row.get(4)?,
                    })
                },
            )
            .map_err(|_| PluginWorkspaceError::Storage)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| PluginWorkspaceError::Storage)
    }

    pub fn blob_resolve(
        &self,
        request: &PluginWorkspaceBlobRequest,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        let session = self.authorized_session(&request.instance_id, "storage.blob")?;
        let path =
            layout::plugin_blob_path(&self.blob_root(), &session.plugin_id, &request.blob_id)
                .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        if !path.is_file() {
            return Err(PluginWorkspaceError::NotFound);
        }
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        conn.query_row(
            "SELECT media_type, size_bytes, filename, created_at FROM plugin_blob \
             WHERE plugin_id=?1 AND workspace_id=?2 AND blob_id=?3",
            rusqlite::params![session.plugin_id, session.workspace_id, request.blob_id],
            |row| {
                Ok(PluginWorkspaceBlobRef {
                    blob_id: request.blob_id.clone(),
                    src: blob_src(&session.token, &request.blob_id),
                    media_type: row.get(0)?,
                    size_bytes: row.get::<_, i64>(1)? as u64,
                    filename: row.get(2)?,
                    created_at: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|_| PluginWorkspaceError::Storage)?
        .ok_or(PluginWorkspaceError::NotFound)
    }

    /// 取图路由用：按会话 token 解析出插件与 workspace，再回吐字节。
    pub fn blob_bytes(
        &self,
        token: &str,
        blob_id: &str,
    ) -> Result<(String, Vec<u8>), PluginWorkspaceError> {
        let now = chrono::Utc::now().timestamp();
        let session = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .get(token)
            .cloned()
            .filter(|record| record.expires_at >= now)
            .ok_or(PluginWorkspaceError::SessionExpired)?;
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
        // 卸载清目录和删库行不在同一事务里，「有行无文件」是可能的，按缺失处理。
        let bytes = std::fs::read(&path).map_err(|_| PluginWorkspaceError::NotFound)?;
        Ok((media_type, bytes))
    }

    /// Host 导入字节；声明类型只用于 json/text，图片仍以魔数为准。
    pub fn blob_import_bytes(
        &self,
        instance_id: &str,
        bytes: &[u8],
        filename: Option<&str>,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        self.blob_import_bytes_with_type(instance_id, bytes, filename, None)
    }

    pub fn blob_import_bytes_with_type(
        &self,
        instance_id: &str,
        bytes: &[u8],
        filename: Option<&str>,
        declared_media_type: Option<&str>,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "storage.blob")?;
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
}
