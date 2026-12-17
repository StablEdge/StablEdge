//! 同仓库写操作互斥 + 取消句柄。
//!
//! - 同一仓库同时只允许一个写操作，第二个请求直接返回 [`codes::BUSY`]（不排队，避免
//!   用户连点造成意外的连续切换 / 拉取）；
//! - 持锁期间登记一个取消信号：`git_cancel` 经 [`cancel`] 置位，挂了信号的
//!   [`super::auth_env::RepoCtx`] 立即丢弃正在等待的子进程（`kill_on_drop` 结束它），
//!   返回 [`codes::CANCELLED`]。只有网络操作与提交（钩子）会挂信号，切换分支等本地
//!   检出不允许中途打断。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use tokio::sync::watch;

use crate::git_status::error::GitStatusError;

use super::codes;

struct Entry {
    op: String,
    cancel: watch::Sender<bool>,
}

static BUSY_REPOS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);

/// 持有期间该仓库视为忙碌；drop 时释放。
pub(super) struct RepoGuard {
    key: String,
    cancel: watch::Receiver<bool>,
}

impl RepoGuard {
    /// 本次操作的取消信号（交给 `RepoCtx::attach_cancel`）。
    pub fn cancel_signal(&self) -> CancelSignal {
        CancelSignal(self.cancel.clone())
    }
}

impl Drop for RepoGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = BUSY_REPOS.lock() {
            map.remove(&self.key);
        }
    }
}

/// 取消信号的接收端。
#[derive(Clone)]
pub(super) struct CancelSignal(watch::Receiver<bool>);

impl CancelSignal {
    /// 已取消时立即返回；否则等到被取消（发送端释放后永久挂起）。
    pub async fn cancelled(&mut self) {
        loop {
            if *self.0.borrow() {
                return;
            }
            if self.0.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    }
}

fn repo_key(root: &Path) -> String {
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let key = canonical.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        key.to_ascii_lowercase()
    } else {
        key
    }
}

/// 尝试占用仓库；已被占用时返回 `BUSY`（可重试），消息带正在执行的操作名。
pub(super) fn acquire(root: &Path, op: &str) -> Result<RepoGuard, GitStatusError> {
    let key = repo_key(root);
    let mut map = BUSY_REPOS
        .lock()
        .map_err(|_| GitStatusError::new(codes::BUSY, "仓库锁状态异常".to_string()))?;
    if let Some(running) = map.get(&key) {
        return Err(GitStatusError::retryable(
            codes::BUSY,
            format!("该仓库正在执行「{}」，暂不能{op}", running.op),
        ));
    }
    let (sender, receiver) = watch::channel(false);
    map.insert(
        key.clone(),
        Entry {
            op: op.to_string(),
            cancel: sender,
        },
    );
    Ok(RepoGuard {
        key,
        cancel: receiver,
    })
}

/// 请求取消该仓库正在执行的操作；没有操作在执行时返回 `false`。
pub(super) fn cancel(root: &Path) -> bool {
    let key = repo_key(root);
    let Ok(map) = BUSY_REPOS.lock() else {
        return false;
    };
    match map.get(&key) {
        Some(entry) => {
            entry.cancel.send_replace(true);
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_acquire_is_busy_until_release() {
        let dir = tempfile::tempdir().unwrap();
        let first = acquire(dir.path(), "switch").expect("first");
        let busy = acquire(dir.path(), "pull").err().expect("busy");
        assert_eq!(busy.code, codes::BUSY);
        assert!(busy.message.contains("switch"));
        drop(first);
        assert!(acquire(dir.path(), "pull").is_ok());
    }

    #[tokio::test]
    async fn cancel_wakes_the_running_operation() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!cancel(dir.path()));
        let guard = acquire(dir.path(), "push").expect("lock");
        let mut signal = guard.cancel_signal();
        assert!(cancel(dir.path()));
        tokio::time::timeout(std::time::Duration::from_secs(1), signal.cancelled())
            .await
            .expect("signal fires");
        drop(guard);
        assert!(!cancel(dir.path()));
    }
}
