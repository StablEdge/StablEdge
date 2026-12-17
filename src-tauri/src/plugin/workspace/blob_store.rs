use crate::plugin::layout;
use crate::storage::db::busy::immediate_with_retry_as;

use super::{
    PluginWorkerBlobRef, PluginWorkspaceBlobRef, PluginWorkspaceError, PluginWorkspaceService,
    SessionRecord,
};

struct StoredBlob {
    blob_id: String,
    media_type: String,
    size_bytes: u64,
    filename: Option<String>,
    created_at: i64,
}

pub(super) fn blob_src(token: &str, blob_id: &str) -> String {
    format!("/secure/plugin-ui/{token}/__blob/{blob_id}")
}

impl PluginWorkspaceService {
    pub(super) fn store_blob(
        &self,
        session: &SessionRecord,
        media_type: &str,
        filename: Option<&str>,
        bytes: &[u8],
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        let stored = self.store_blob_for_scope(
            &session.plugin_id,
            &session.workspace_id,
            media_type,
            filename,
            bytes,
        )?;
        Ok(PluginWorkspaceBlobRef {
            src: blob_src(&session.token, &stored.blob_id),
            blob_id: stored.blob_id,
            media_type: stored.media_type,
            size_bytes: stored.size_bytes,
            filename: stored.filename,
            created_at: stored.created_at,
        })
    }

    pub(super) fn store_worker_blob(
        &self,
        plugin_id: &str,
        worker_id: &str,
        media_type: &str,
        filename: Option<&str>,
        bytes: &[u8],
    ) -> Result<PluginWorkerBlobRef, PluginWorkspaceError> {
        let stored = self.store_blob_for_scope(
            plugin_id,
            &worker_blob_scope(worker_id),
            media_type,
            filename,
            bytes,
        )?;
        Ok(PluginWorkerBlobRef {
            blob_id: stored.blob_id,
            media_type: stored.media_type,
            size_bytes: stored.size_bytes,
            filename: stored.filename,
            created_at: stored.created_at,
        })
    }

    fn store_blob_for_scope(
        &self,
        plugin_id: &str,
        scope_id: &str,
        media_type: &str,
        filename: Option<&str>,
        bytes: &[u8],
    ) -> Result<StoredBlob, PluginWorkspaceError> {
        let size = bytes.len() as i64;
        let total_limit = self.blob_limits().1;
        // 落盘前先粗查一次，放不下就不写文件；权威判定在下面的写事务里。
        check_blob_quota(self.blob_used_bytes(plugin_id)?, size, total_limit)?;
        let blob_id = uuid::Uuid::new_v4().simple().to_string();
        let path = layout::plugin_blob_path(&self.blob_root(), plugin_id, &blob_id)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| PluginWorkspaceError::Storage)?;
        }
        // 文件先落盘再写库：反过来的话写库成功、落盘失败会留下永远 404 的行。
        std::fs::write(&path, bytes).map_err(|_| PluginWorkspaceError::Storage)?;
        let created_at = chrono::Utc::now().timestamp();
        // 配额复核与写行同在 IMMEDIATE 写锁内：并发上传时后来者看到前者已提交的用量，
        // 不会两边都按旧用量放行而合计超额；锁争用时整体重做。
        let inserted = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)
            .and_then(|conn| {
                immediate_with_retry_as(
                    &conn,
                    |tx| {
                        check_blob_quota(used_blob_bytes(tx, plugin_id)?, size, total_limit)?;
                        tx.execute(
                            "INSERT INTO plugin_blob(plugin_id,workspace_id,blob_id,media_type,\
                             filename,size_bytes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                            rusqlite::params![
                                plugin_id, scope_id, blob_id, media_type, filename, size,
                                created_at
                            ],
                        )
                        .map(|_| ())
                        .map_err(|_| PluginWorkspaceError::Storage)
                    },
                    |_| PluginWorkspaceError::Storage,
                )
            });
        if let Err(error) = inserted {
            let _ = std::fs::remove_file(&path);
            return Err(error);
        }
        Ok(StoredBlob {
            blob_id,
            media_type: media_type.to_owned(),
            size_bytes: size as u64,
            filename: filename.map(str::to_owned),
            created_at,
        })
    }

    pub(super) fn blob_used_bytes(&self, plugin_id: &str) -> Result<i64, PluginWorkspaceError> {
        let conn = crate::storage::db::open_user_db(&self.user_root())
            .map_err(|_| PluginWorkspaceError::Storage)?;
        used_blob_bytes(&conn, plugin_id)
    }

    pub(super) fn blob_root(&self) -> std::path::PathBuf {
        self.data_root()
    }
}

fn used_blob_bytes(
    conn: &rusqlite::Connection,
    plugin_id: &str,
) -> Result<i64, PluginWorkspaceError> {
    conn.query_row(
        "SELECT COALESCE(SUM(size_bytes),0) FROM plugin_blob WHERE plugin_id=?1",
        [plugin_id],
        |row| row.get(0),
    )
    .map_err(|_| PluginWorkspaceError::Storage)
}

fn check_blob_quota(used: i64, size: i64, total_limit: i64) -> Result<(), PluginWorkspaceError> {
    let projected = used + size;
    if projected > total_limit {
        return Err(PluginWorkspaceError::BlobTotalQuotaExceeded {
            used_bytes: used as u64,
            actual_bytes: size as u64,
            projected_bytes: projected as u64,
            limit_bytes: total_limit as u64,
        });
    }
    Ok(())
}

/// Worker 自产 Blob 在 `plugin_blob.workspace_id` 列里的作用域前缀。界面作用域取自
/// manifest 的 workspace / topbar id，校验要求首字符为小写字母、只含 `[a-z0-9_-]`
/// （`manifest::path_rules::valid_workspace_id`、schema `$defs/localId`），不可能以 `_` 开头，
/// 所以凭这个前缀就能区分 Worker 作用域与界面作用域。
pub(super) const WORKER_BLOB_SCOPE_PREFIX: &str = "__worker__:";

pub(super) fn worker_blob_scope(worker_id: &str) -> String {
    format!("{WORKER_BLOB_SCOPE_PREFIX}{worker_id}")
}

pub(super) fn is_worker_blob_scope(scope_id: &str) -> bool {
    scope_id.starts_with(WORKER_BLOB_SCOPE_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::blob_src;

    #[test]
    fn blob_src_is_rooted_at_the_session_not_the_entrypoint_directory() {
        let src = blob_src("session-token", "0123456789abcdef0123456789abcdef");
        assert_eq!(
            src,
            "/secure/plugin-ui/session-token/__blob/0123456789abcdef0123456789abcdef"
        );
        assert!(!src.contains("payload/ui/"));
    }

    #[test]
    fn reopening_refreshes_only_the_session_url_not_the_persistent_blob_id() {
        let blob_id = "0123456789abcdef0123456789abcdef";
        let before_close = blob_src("old-session", blob_id);
        let after_reopen = blob_src("new-session", blob_id);
        assert_ne!(before_close, after_reopen);
        assert!(before_close.ends_with(&format!("/__blob/{blob_id}")));
        assert!(after_reopen.ends_with(&format!("/__blob/{blob_id}")));
    }
}
