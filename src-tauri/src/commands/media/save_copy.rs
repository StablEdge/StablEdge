//! `media_save_copy` 的业务实现：把本地媒体文件复制到用户选的路径。

use std::path::{Path, PathBuf};

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::path_norm::external_string;
use crate::security::FileSecurityGuard;

use super::codes::{MEDIA_OP_FAILED, MEDIA_SAVE_SOURCE_DENIED, OP_SAVE_COPY as OP};
use super::paths::check_dest;

/// 源文件过文件网关读校验，且必须是已存在的普通文件。
pub fn checked_source(op: &str, guard: &FileSecurityGuard, src: &str) -> CommandResult<PathBuf> {
    let resolved = guard
        .validate_read_path_for_thread(src, None)
        .map_err(|e| SerializableError::new(MEDIA_SAVE_SOURCE_DENIED, format!("{op}: {e}")))?;
    if !resolved.is_file() {
        return Err(SerializableError::new(
            MEDIA_SAVE_SOURCE_DENIED,
            format!("{op}: 源文件不存在"),
        ));
    }
    Ok(resolved)
}

/// 复制 `src` 到 `dest`，返回写入后的路径（外部格式）。
pub async fn save_copy(
    guard: &FileSecurityGuard,
    src: &str,
    dest: &str,
    protected_roots: &[PathBuf],
) -> CommandResult<String> {
    let source = checked_source(OP, guard, src)?;
    let target = check_dest(OP, Path::new(dest), Some(&source), protected_roots)?;
    tokio::fs::copy(&source, &target)
        .await
        .map_err(|e| SerializableError::new(MEDIA_OP_FAILED, format!("{OP}.copy: {e}")))?;
    Ok(external_string(&target))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::media::codes::{MEDIA_SAVE_DEST_DENIED, MEDIA_SAVE_SAME_PATH};
    use crate::security::user_config::AccessScope;
    use crate::security::UserConfig;

    /// Restricted 档：只放行 `user_root`（含 conversations）与工作区。
    fn restricted_guard(user_root: &Path) -> FileSecurityGuard {
        let mut config = UserConfig::default_config(user_root);
        config.access_scope = AccessScope::Restricted;
        config.knowledge_base_path = user_root.join("kb");
        config.workspace_paths = Vec::new();
        let conversations = user_root.join("conversations");
        let mut guard = FileSecurityGuard::new(&config, user_root, &conversations);
        guard.set_workspace_runtime(user_root.join("projects"), None, true);
        guard
    }

    fn str_of(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[tokio::test]
    async fn copies_allowed_source_to_dest() {
        let root = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        let src = root.path().join("conversations").join("t1").join("a.png");
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::write(&src, b"img").unwrap();
        let dest = out.path().join("copy.png");
        let written = save_copy(&guard, &str_of(&src), &str_of(&dest), &[])
            .await
            .unwrap();
        assert!(written.ends_with("copy.png"));
        assert_eq!(std::fs::read(&dest).unwrap(), b"img");
    }

    #[tokio::test]
    async fn rejects_source_outside_gateway_scope() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        let src = elsewhere.path().join("secret.png");
        std::fs::write(&src, b"img").unwrap();
        let dest = elsewhere.path().join("copy.png");
        let err = save_copy(&guard, &str_of(&src), &str_of(&dest), &[])
            .await
            .unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_SOURCE_DENIED);
        assert!(!dest.exists());
    }

    #[tokio::test]
    async fn rejects_overwriting_source_and_protected_dest() {
        let root = tempfile::tempdir().unwrap();
        let guard = restricted_guard(root.path());
        let src = root.path().join("conversations").join("a.png");
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::write(&src, b"img").unwrap();
        let err = save_copy(&guard, &str_of(&src), &str_of(&src), &[])
            .await
            .unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_SAME_PATH);
        let protected = vec![root.path().to_path_buf()];
        let dest = root.path().join("b.png");
        let err = save_copy(&guard, &str_of(&src), &str_of(&dest), &protected)
            .await
            .unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_DEST_DENIED);
    }
}
