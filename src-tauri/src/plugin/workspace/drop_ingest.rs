//! 文件拖放摆渡：宿主读盘、写进插件 blob 存储，插件只收 blob 描述。
//!
//! 这是宿主与插件之间唯一的"宿主把文件递给插件"通道。设计立场：
//! - 插件**永远拿不到 OS 路径**——路径只在宿主侧存在，插件看到的是 blob id；
//! - 接受范围由签名清单的 `workspaces[].drops` 声明，宿主不做任何猜测：
//!   没声明就整体拒绝，声明外的扩展名/体积/数量一律回绝；
//! - 全量预检后再落盘。拖放是一次用户动作，要么整批成功要么整批失败，
//!   "8 个文件进了 5 个"这种结果没人能对它做出正确的后续操作。

use std::path::Path;

use crate::plugin::manifest::PluginWorkspaceDrops;

use super::blob_media::media_type_for_extension;
use super::{PluginWorkspaceBlobRef, PluginWorkspaceError, PluginWorkspaceService};

impl PluginWorkspaceService {
    /// 把一批宿主侧文件按清单声明摆渡进插件 blob 存储。
    ///
    /// 调用方是宿主主窗口（可信 UI），路径来自 Tauri 原生拖放事件或应用内
    /// 文件树拖拽——与聊天附件、文件面板复制走同一信任模型。
    pub fn ingest_dropped_files(
        &self,
        instance_id: &str,
        paths: &[String],
    ) -> Result<Vec<PluginWorkspaceBlobRef>, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, "storage.blob")?;
        let plugin = self
            .registry
            .get(&session.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::Disabled)?;
        let declaration = plugin
            .manifest
            .effective_workspaces()
            .iter()
            .find(|workspace| workspace.id == session.workspace_id)
            .and_then(|workspace| workspace.drops.clone())
            // 未声明 `drops` 的工作区不该收到这个调用；到了这里就是权限问题。
            .ok_or(PluginWorkspaceError::PermissionDenied)?;

        if paths.is_empty() || paths.len() > declaration.max_files as usize {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let item_limit = self.blob_item_limit();
        // 先全量预检（扩展名 + 体积），任何一个不合格整批拒绝，不留半批结果。
        for path in paths {
            check_dropped_file(Path::new(path), &declaration, item_limit)?;
        }

        let mut ingested = Vec::with_capacity(paths.len());
        for path in paths {
            let path = Path::new(path);
            // 预检和读取之间文件可能被换掉，读后再核一次体积。
            let bytes = std::fs::read(path).map_err(|_| PluginWorkspaceError::NotFound)?;
            if bytes.len() as u64 > declaration.max_bytes.min(item_limit) {
                self.rollback_ingested(instance_id, &ingested);
                return Err(PluginWorkspaceError::QuotaExceeded);
            }
            let filename = path
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.chars().take(255).collect::<String>());
            // 与对话框打开走同一条类型判定：图片/音频仍以魔数为准，json/txt
            // 只有带上按扩展名推出的声明类型才会被 `resolve_media_type` 接受。
            // 以前这里不传声明类型，导致清单明明声明了 `json`/`txt`，拖进来却
            // 一律 `UnsafePath`（能力探测报告 P1-1 “只收 PNG”）。
            let declared = declared_media_type(path);
            match self.blob_import_bytes_with_type(
                instance_id,
                &bytes,
                filename.as_deref(),
                declared,
            ) {
                Ok(blob) => ingested.push(blob),
                Err(error) => {
                    self.rollback_ingested(instance_id, &ingested);
                    return Err(error);
                }
            }
        }
        Ok(ingested)
    }

    /// 中途失败时清掉已落盘的部分，维持"整批成功或整批失败"。
    /// 删除失败只会留下孤儿 blob，占配额但无害，不值得为它再引入重试。
    fn rollback_ingested(&self, instance_id: &str, ingested: &[PluginWorkspaceBlobRef]) {
        for blob in ingested {
            let _ = self.blob_delete(&super::PluginWorkspaceBlobRequest {
                instance_id: instance_id.to_owned(),
                blob_id: blob.blob_id.clone(),
            });
        }
    }
}

/// 按扩展名给出声明媒体类型；未知扩展名返回 `None`，交由魔数判定兜底。
fn declared_media_type(path: &Path) -> Option<&'static str> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .and_then(|extension| media_type_for_extension(&extension))
}

/// 单文件预检：扩展名必须命中声明白名单（大小写不敏感，声明侧恒为小写），
/// 必须是常规文件，体积在声明上限与 blob 单对象上限之内。
fn check_dropped_file(
    path: &Path,
    declaration: &PluginWorkspaceDrops,
    blob_item_limit: u64,
) -> Result<(), PluginWorkspaceError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or(PluginWorkspaceError::UnsafePath)?;
    if !declaration.extensions.contains(&extension) {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    let metadata = std::fs::metadata(path).map_err(|_| PluginWorkspaceError::NotFound)?;
    if !metadata.is_file() {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    // 声明的上限之外，还要守 blob 单对象上限——清单校验保证声明不超过宿主硬顶，
    // 但这里再取 min 一次，让这条路径不依赖清单校验的正确性。
    if metadata.len() == 0 || metadata.len() > declaration.max_bytes.min(blob_item_limit) {
        return Err(PluginWorkspaceError::QuotaExceeded);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn declaration(extensions: &[&str], max_bytes: u64) -> PluginWorkspaceDrops {
        PluginWorkspaceDrops {
            extensions: extensions.iter().map(|item| (*item).to_owned()).collect(),
            max_files: 4,
            max_bytes,
        }
    }

    fn check(path: &Path, drops: &PluginWorkspaceDrops) -> Result<(), PluginWorkspaceError> {
        check_dropped_file(
            path,
            drops,
            crate::security::user_config::PLUGIN_BLOB_ITEM_DEFAULT_BYTES,
        )
    }

    #[test]
    fn check_rejects_undeclared_extension_and_missing_extension() {
        let dir = tempfile::tempdir().unwrap();
        let audio = dir.path().join("voice.wav");
        std::fs::write(&audio, b"RIFF").unwrap();
        let noext = dir.path().join("voice");
        std::fs::write(&noext, b"RIFF").unwrap();

        let drops = declaration(&["wav"], 1024);
        assert!(check(&audio, &drops).is_ok());
        assert!(matches!(
            check(&noext, &drops),
            Err(PluginWorkspaceError::UnsafePath)
        ));
        assert!(matches!(
            check(&audio, &declaration(&["mp3"], 1024)),
            Err(PluginWorkspaceError::UnsafePath)
        ));
    }

    /// 拖放 json/txt 必须带声明类型进 blob 判定，否则 `resolve_media_type`
    /// 对无魔数内容一律拒绝。
    #[test]
    fn declared_media_type_follows_dialog_extension_map() {
        assert_eq!(
            declared_media_type(Path::new("notes.JSON")),
            Some("application/json")
        );
        assert_eq!(
            declared_media_type(Path::new("readme.txt")),
            Some("text/plain")
        );
        assert_eq!(declared_media_type(Path::new("archive.7z")), None);
        assert_eq!(declared_media_type(Path::new("noext")), None);
    }

    #[test]
    fn check_matches_extension_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        let upper = dir.path().join("VOICE.WAV");
        std::fs::write(&upper, b"RIFF").unwrap();
        assert!(check(&upper, &declaration(&["wav"], 1024)).is_ok());
    }

    #[test]
    fn check_enforces_size_bounds_and_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        let audio = dir.path().join("voice.wav");
        std::fs::write(&audio, vec![0u8; 8]).unwrap();
        // 超过声明上限。
        assert!(matches!(
            check(&audio, &declaration(&["wav"], 4)),
            Err(PluginWorkspaceError::QuotaExceeded)
        ));
        // 空文件。
        let empty = dir.path().join("empty.wav");
        std::fs::write(&empty, b"").unwrap();
        assert!(matches!(
            check(&empty, &declaration(&["wav"], 1024)),
            Err(PluginWorkspaceError::QuotaExceeded)
        ));
        // 目录不是常规文件。
        let folder = dir.path().join("folder.wav");
        std::fs::create_dir(&folder).unwrap();
        assert!(matches!(
            check(&folder, &declaration(&["wav"], 1024)),
            Err(PluginWorkspaceError::UnsafePath)
        ));
        // 不存在的路径。
        assert!(matches!(
            check(&dir.path().join("gone.wav"), &declaration(&["wav"], 1024)),
            Err(PluginWorkspaceError::NotFound)
        ));
    }
}
