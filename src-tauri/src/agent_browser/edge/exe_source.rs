//! 浏览器可执行文件从哪来。
//!
//! Windows 上应用启动时就找好了 Edge，路径是固定的。Linux 上的 Google Chrome 是用户自己
//! 装的，启动时可能还没装，所以拖到第一次真要起浏览器时才找：找到后记住，没找到就把
//! 原因报给调用方，下次再找一遍。这样用户装好 Chrome 后不用重启应用。

use super::super::backend::BackendResult;
use super::super::AgentBrowserError;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

/// 现找可执行文件的函数。可以阻塞（查找会起子进程读版本），由 [`ExeSource::resolve`]
/// 放到阻塞线程里跑。
pub type ExeResolver = Arc<dyn Fn() -> BackendResult<PathBuf> + Send + Sync>;

pub enum ExeSource {
    /// 构造时就确定的路径。
    Fixed(PathBuf),
    /// 用到时才找，成功后记在 `found` 里。
    Lazy {
        resolver: ExeResolver,
        found: OnceLock<PathBuf>,
    },
}

impl ExeSource {
    // 只有 Linux 走懒查找；其它平台上只有单测会构造它。
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub fn lazy(resolver: ExeResolver) -> Self {
        Self::Lazy {
            resolver,
            found: OnceLock::new(),
        }
    }

    /// 取可执行文件路径。懒查找失败时原样返回查找函数给的错误，且不记住失败。
    pub async fn resolve(&self) -> BackendResult<PathBuf> {
        let (resolver, found) = match self {
            Self::Fixed(exe) => return Ok(exe.clone()),
            Self::Lazy { resolver, found } => (resolver, found),
        };
        if let Some(exe) = found.get() {
            return Ok(exe.clone());
        }
        let resolver = Arc::clone(resolver);
        let exe = tokio::task::spawn_blocking(move || resolver())
            .await
            .map_err(|e| {
                AgentBrowserError::Internal(format!("Locate browser task failed: {e}"))
            })??;
        Ok(found.get_or_init(|| exe).clone())
    }
}

impl From<PathBuf> for ExeSource {
    fn from(exe: PathBuf) -> Self {
        Self::Fixed(exe)
    }
}

impl std::fmt::Debug for ExeSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Fixed(exe) => f.debug_tuple("Fixed").field(exe).finish(),
            Self::Lazy { found, .. } => f.debug_struct("Lazy").field("found", found).finish(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const NOT_FOUND: &str = "no browser";

    fn exe() -> PathBuf {
        std::env::temp_dir().join("exe-source-test").join("browser")
    }

    /// 前 `failures` 次返回错误、之后返回 [`exe`] 的查找函数，外加它被调用的次数。
    fn resolver_failing_first(failures: usize) -> (ExeResolver, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&calls);
        let resolver: ExeResolver = Arc::new(move || {
            if counter.fetch_add(1, Ordering::SeqCst) < failures {
                Err(AgentBrowserError::Unsupported(NOT_FOUND.to_string()))
            } else {
                Ok(exe())
            }
        });
        (resolver, calls)
    }

    #[tokio::test]
    async fn a_fixed_path_is_returned_as_is() {
        let source = ExeSource::from(exe());
        assert_eq!(source.resolve().await.unwrap(), exe());
    }

    #[tokio::test]
    async fn a_successful_lookup_runs_once() {
        let (resolver, calls) = resolver_failing_first(0);
        let source = ExeSource::lazy(resolver);
        assert_eq!(source.resolve().await.unwrap(), exe());
        assert_eq!(source.resolve().await.unwrap(), exe());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_failed_lookup_is_reported_and_retried_next_time() {
        let (resolver, calls) = resolver_failing_first(1);
        let source = ExeSource::lazy(resolver);
        let error = source.resolve().await.expect_err("first lookup fails");
        assert!(matches!(error, AgentBrowserError::Unsupported(ref m) if m == NOT_FOUND));
        // 用户装好浏览器后再用：不重启应用也能找到。
        assert_eq!(source.resolve().await.unwrap(), exe());
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }
}
