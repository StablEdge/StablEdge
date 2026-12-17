//! 复制 Edge 的 Cookie 库到临时目录再读：Edge 的库不能原地打开（会抢锁）。
//!
//! SQLite 的最新写入可能还在 `-wal` 里（Edge 运行期间与刚退出时常见），只复制主库会读到
//! 旧的登录态，所以 `-wal` / `-journal` 随主库一起复制；副本连同 SQLite 读取时自建的
//! `-shm` 在 [`TempCopy`] 释放时一并删除。

use super::EdgeCookieError;
use std::path::{Path, PathBuf};

/// 随主库复制的旁路文件。
const COPIED_SIDECARS: [&str; 2] = ["-wal", "-journal"];
/// 释放时要清理的全部旁路文件（含 SQLite 读副本时自建的 `-shm`）。
const CLEANUP_SIDECARS: [&str; 3] = ["-wal", "-journal", "-shm"];
const COPY_PREFIX: &str = "stabledge-edge-cookies";

/// 临时副本，读完即删（含旁路文件）。
pub(super) struct TempCopy(pub(super) PathBuf);

impl Drop for TempCopy {
    fn drop(&mut self) {
        for suffix in CLEANUP_SIDECARS {
            let _ = std::fs::remove_file(with_suffix(&self.0, suffix));
        }
        let _ = std::fs::remove_file(&self.0);
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut raw = path.as_os_str().to_owned();
    raw.push(suffix);
    PathBuf::from(raw)
}

fn is_sharing_violation(e: &std::io::Error) -> bool {
    // ERROR_SHARING_VIOLATION / ERROR_LOCK_VIOLATION
    matches!(e.raw_os_error(), Some(32) | Some(33))
}

fn copy_one(from: &Path, to: &Path) -> Result<(), EdgeCookieError> {
    match std::fs::copy(from, to) {
        Ok(_) => Ok(()),
        Err(e) if is_sharing_violation(&e) => Err(EdgeCookieError::Locked),
        Err(e) => Err(EdgeCookieError::Unreadable(e.to_string())),
    }
}

/// 把 `profile_dir` 下的 Cookie 库（含旁路文件）复制到 `temp_dir`。
pub(super) fn copy_cookie_db_to(
    profile_dir: &Path,
    temp_dir: &Path,
) -> Result<TempCopy, EdgeCookieError> {
    let source = [
        profile_dir.join("Network").join("Cookies"),
        profile_dir.join("Cookies"),
    ]
    .into_iter()
    .find(|p| p.is_file())
    .ok_or(EdgeCookieError::NotInstalled)?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let copy = TempCopy(temp_dir.join(format!("{COPY_PREFIX}-{}-{nanos}.db", std::process::id())));
    copy_one(&source, &copy.0)?;
    for suffix in COPIED_SIDECARS {
        let side = with_suffix(&source, suffix);
        if side.is_file() {
            copy_one(&side, &with_suffix(&copy.0, suffix))?;
        }
    }
    Ok(copy)
}

pub(super) fn copy_cookie_db(profile_dir: &Path) -> Result<TempCopy, EdgeCookieError> {
    copy_cookie_db_to(profile_dir, &std::env::temp_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_wal_alongside_db_and_cleans_up() {
        let profile = tempfile::tempdir().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let network = profile.path().join("Network");
        std::fs::create_dir_all(&network).unwrap();
        std::fs::write(network.join("Cookies"), b"db").unwrap();
        std::fs::write(network.join("Cookies-wal"), b"wal").unwrap();

        let copy = copy_cookie_db_to(profile.path(), temp.path()).unwrap();
        let wal = with_suffix(&copy.0, "-wal");
        assert_eq!(std::fs::read(&copy.0).unwrap(), b"db");
        assert_eq!(std::fs::read(&wal).unwrap(), b"wal");
        assert!(!with_suffix(&copy.0, "-journal").exists());
        std::fs::write(with_suffix(&copy.0, "-shm"), b"shm").unwrap();
        drop(copy);
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }

    #[test]
    fn missing_db_means_not_installed() {
        let profile = tempfile::tempdir().unwrap();
        assert!(matches!(
            copy_cookie_db_to(profile.path(), profile.path()),
            Err(EdgeCookieError::NotInstalled)
        ));
    }
}
