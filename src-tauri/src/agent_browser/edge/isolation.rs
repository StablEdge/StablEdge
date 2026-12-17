//! 按 thread 换用独立 profile（外部任务会话隔离，见 `service::external`）。
//!
//! - 目录由服务层给定（`profile::external_profile_dir`），每次为该 thread 启动进程前清空，
//!   保证是空白身份、不残留上一轮的 Cookie；
//! - 进程关停（`close`、空闲回收、超额淘汰、换目录）时连同换目录重试用的 `.retry` 兄弟目录一起删掉，
//!   目录不随 thread 无限积累。删不掉只记 debug（Edge 刚退出时文件可能还被占用），下次启动前会再清；
//! - 进程崩溃或强退留下的目录：每次给某 thread 设独立目录时，先把同一父目录下不属于本次目标、
//!   也不属于当前在跑的会话的子目录全部删掉（[`sweep_stale`]）。

use super::backend::EdgeCdpBackend;
use super::scripts::sanitize_dir_name;
use std::path::{Path, PathBuf};
use std::sync::PoisonError;

/// 与 `process::fallback_profile_dir` 的后缀一致。
const RETRY_SUFFIX: &str = ".retry";

fn remove_quietly(dir: &Path) {
    let mut retry = dir.as_os_str().to_owned();
    retry.push(RETRY_SUFFIX);
    for target in [dir.to_path_buf(), PathBuf::from(retry)] {
        if let Err(error) = std::fs::remove_dir_all(&target) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::debug!(target: "stabledge::agent_browser", %error, "remove isolated agent browser profile failed");
            }
        }
    }
}

/// 删掉 `root` 下不在 `keep` 里的子目录（`.retry` 兄弟目录跟着它的本体走）。`root` 不存在时什么都不做。
fn sweep_stale(root: &Path, keep: &[PathBuf]) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let base = root.join(name.strip_suffix(RETRY_SUFFIX).unwrap_or(&name));
        if !keep.contains(&base) {
            remove_quietly(&base);
        }
    }
}

impl EdgeCdpBackend {
    /// 清扫 `target` 所在父目录里的残留：只留 `target` 与当前在跑会话的独立目录。
    async fn sweep_isolated(&self, target: &Path) {
        let Some(root) = target.parent() else {
            return;
        };
        let running: Vec<String> = self.sessions.lock().await.keys().cloned().collect();
        let mut keep: Vec<PathBuf> = {
            let overrides = self
                .profile_overrides
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            running
                .iter()
                .filter_map(|thread| overrides.get(thread).cloned())
                .collect()
        };
        keep.push(target.to_path_buf());
        sweep_stale(root, &keep);
    }

    fn override_of(&self, thread_id: &str) -> Option<PathBuf> {
        self.profile_overrides
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(thread_id)
            .cloned()
    }

    /// 启动进程用的 profile 目录：有独立目录时先清空再用，否则用共享规则下的 thread 子目录。
    pub(super) fn profile_for(&self, thread_id: &str) -> PathBuf {
        match self.override_of(thread_id) {
            Some(dir) => {
                remove_quietly(&dir);
                dir
            }
            None => (self.profile_dir)().join(sanitize_dir_name(thread_id)),
        }
    }

    /// 进程关停后删掉该 thread 的独立目录（没有独立目录时什么都不做）。
    pub(super) fn discard_isolated(&self, thread_id: &str) {
        if let Some(dir) = self.override_of(thread_id) {
            remove_quietly(&dir);
        }
    }

    /// [`crate::agent_browser::backend::BrowserBackend::set_profile_override`] 的实现：目录变了且有进程在跑时
    /// 先关掉它（关停按旧设置删旧的独立目录），再换设置。
    pub(super) async fn override_profile(&self, thread_id: &str, dir: Option<PathBuf>) -> bool {
        if let Some(target) = dir.as_deref() {
            self.sweep_isolated(target).await;
        }
        if self.override_of(thread_id) == dir {
            return false;
        }
        let running = self.sessions.lock().await.contains_key(thread_id);
        if running {
            self.shutdown_thread(thread_id).await;
        }
        let mut overrides = self
            .profile_overrides
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match dir {
            Some(dir) => overrides.insert(thread_id.to_string(), dir),
            None => overrides.remove(thread_id),
        };
        running
    }
}

#[cfg(test)]
mod tests {
    use super::{remove_quietly, sweep_stale};

    #[test]
    fn removes_dir_and_retry_sibling_and_ignores_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("t1");
        let retry = tmp.path().join("t1.retry");
        std::fs::create_dir_all(dir.join("Default")).unwrap();
        std::fs::create_dir_all(&retry).unwrap();
        std::fs::write(dir.join("Default").join("Cookies"), b"x").unwrap();
        remove_quietly(&dir);
        assert!(!dir.exists() && !retry.exists());
        remove_quietly(&dir);
    }

    #[test]
    fn sweep_keeps_only_current_thread_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("external").join("edge");
        let current = root.join("thread-now");
        for name in [
            "thread-now",
            "thread-now.retry",
            "crashed-a",
            "crashed-b",
            "crashed-b.retry",
        ] {
            std::fs::create_dir_all(root.join(name).join("Default")).unwrap();
        }
        sweep_stale(&root, std::slice::from_ref(&current));
        let mut left: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, vec!["thread-now", "thread-now.retry"]);
        sweep_stale(&tmp.path().join("missing"), &[]);
    }
}
