//! Excel Canvas 会话临时目录（附录 A.1 / A.7）：存储域 `user.office_xlsx_tmp`（注册表 v23，`registry_compact.rs`）。
//!
//! 子目录 `save/` 是按路径保存的临时输出（批 2），`spill/` 是大表落盘副本（批 4）。
//! 各批只经这里取路径，不自写路径常量。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tokio::sync::Mutex;

use crate::commands::error::SerializableError;

use super::types::codes;

const USER_CACHE_DIR: &str = "cache";
const XLSX_TMP_DIR: &str = "office_xlsx_tmp";

/// 只拼路径，不建目录；要写文件请用 [`ensure_xlsx_tmp_dir`]。
pub(crate) fn xlsx_tmp_dir(user_root: &Path) -> PathBuf {
    user_root.join(USER_CACHE_DIR).join(XLSX_TMP_DIR)
}

/// 本进程里已经清过的临时目录：每个 user_root 在宿主启动后第一次使用时整目录清掉上个进程的残留。
fn swept_tmp_dirs() -> &'static Mutex<HashSet<PathBuf>> {
    static SWEPT: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    SWEPT.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 取临时目录并保证它存在。本进程第一次用到某个 user_root 时先清空（启动清理），所以不在 setup 里另做清理。
/// 保存、落盘写临时文件前都调它，不要只拼路径就写。
pub(crate) async fn ensure_xlsx_tmp_dir(user_root: &Path) -> Result<PathBuf, SerializableError> {
    let dir = xlsx_tmp_dir(user_root);
    let mut swept = swept_tmp_dirs().lock().await;
    if swept.insert(dir.clone()) {
        match tokio::fs::remove_dir_all(&dir).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::warn!(target: "office_xlsx", "tmp sweep failed: {e}"),
        }
    }
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn first_use_sweeps_leftovers_then_keeps_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let dir = xlsx_tmp_dir(temp.path());
        assert_eq!(dir, temp.path().join("cache/office_xlsx_tmp"));
        std::fs::create_dir_all(dir.join("save")).expect("mkdir");
        std::fs::write(dir.join("save/old.xlsx"), b"x").expect("write");

        assert_eq!(ensure_xlsx_tmp_dir(temp.path()).await.expect("ensure"), dir);
        assert!(!dir.join("save/old.xlsx").exists());

        std::fs::write(dir.join("keep.xlsx"), b"y").expect("write");
        ensure_xlsx_tmp_dir(temp.path())
            .await
            .expect("ensure again");
        assert!(dir.join("keep.xlsx").exists());
    }
}
