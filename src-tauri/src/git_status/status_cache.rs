//! `git_status` 命令的单飞 + 短 TTL 缓存，以及加载并发上限。
//!
//! 为什么要有：状态栏聚焦、文件树、工具结果节流、`git_repo_changed` 会在一两秒内对同一仓库
//! 连发多次 `git_status`，每次加载要起 7～8 个 git 子进程，叠加起来会把宿主拖慢。
//!
//! - 同一仓库（规范化后的根路径）同时只跑一次加载，其余请求等同一个结果；
//! - 成功结果在 TTL 内直接复用；失败不缓存，下一次请求重新加载；
//! - 真正加载前要先拿到 permit，**只排队不拒绝**，排队时间不计入任何 git 子进程的超时；
//!   等待者只等结果，不拿 permit，读写缓存也不持有 permit；
//! - 写操作、`git_repo_changed`、终端命令结束等处调用 [`invalidate`] / [`invalidate_all`]，
//!   宁可多失效。失效时在途的加载结果不再写回缓存。
//!
//! 只有 `commands::git::git_status` 走这里；`load_git_status` 本身不缓存（写后立即读的调用方
//! 与测试直接用它）。

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::future::{BoxFuture, FutureExt, Shared};
use tokio::sync::Semaphore;

use super::error::GitStatusError;
use super::throttle_constants::{
    STATUS_CACHE_TTL, STATUS_LOAD_MAX_CONCURRENCY, STATUS_QUEUE_LOG_THRESHOLD,
};
use super::GitStatusResponse;

/// Windows 规范化路径的 verbatim 前缀；比较前去掉，避免和普通写法对不上。
const VERBATIM_UNC_PREFIX: &str = r"\\?\UNC\";
const VERBATIM_PREFIX: &str = r"\\?\";
const UNC_PREFIX: &str = "//";
const SEPARATOR: char = '/';

type SharedLoad<V, E> = Shared<BoxFuture<'static, Result<V, E>>>;

enum Entry<V, E> {
    Loading { id: u64, load: SharedLoad<V, E> },
    Ready { at: Instant, value: V },
}

struct Inner<V, E> {
    next_id: u64,
    entries: HashMap<String, Entry<V, E>>,
}

enum Lookup<V, E> {
    Hit(V),
    Join(u64, SharedLoad<V, E>),
    Miss,
}

/// 按仓库根单飞的结果缓存（泛型便于注入计数加载函数做单测）。
pub(crate) struct StatusCache<V, E> {
    ttl: Duration,
    permits: Arc<Semaphore>,
    inner: Mutex<Inner<V, E>>,
}

impl<V, E> StatusCache<V, E>
where
    V: Clone + Send + Sync + 'static,
    E: Clone + Send + Sync + 'static,
{
    pub(crate) fn new(ttl: Duration, max_concurrency: usize) -> Self {
        Self {
            ttl,
            permits: Arc::new(Semaphore::new(max_concurrency)),
            inner: Mutex::new(Inner {
                next_id: 0,
                entries: HashMap::new(),
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner<V, E>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 命中新鲜结果直接返回；有在途加载就等它；否则由本次请求发起加载。
    /// `loader` 只在未命中时调用一次，它返回的 future 才真正跑 git。
    pub(crate) async fn get_or_load<F, Fut>(&self, root: &Path, loader: F) -> Result<V, E>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<V, E>> + Send + 'static,
    {
        let key = cache_key(root);
        let (id, load) = {
            let mut inner = self.lock();
            let lookup = match inner.entries.get(&key) {
                Some(Entry::Ready { at, value }) if at.elapsed() < self.ttl => {
                    Lookup::Hit(value.clone())
                }
                Some(Entry::Loading { id, load }) => Lookup::Join(*id, load.clone()),
                _ => Lookup::Miss,
            };
            match lookup {
                Lookup::Hit(value) => return Ok(value),
                Lookup::Join(id, load) => (id, load),
                Lookup::Miss => {
                    inner.next_id += 1;
                    let id = inner.next_id;
                    let load = self.start(&key, loader());
                    let entry = Entry::Loading {
                        id,
                        load: load.clone(),
                    };
                    inner.entries.insert(key.clone(), entry);
                    (id, load)
                }
            }
        };
        let result = load.await;
        self.settle(&key, id, result.as_ref().ok());
        result
    }

    /// 包一层排队：拿到 permit 才开始跑，permit 持有到本次加载结束。
    fn start<Fut>(&self, key: &str, load: Fut) -> SharedLoad<V, E>
    where
        Fut: Future<Output = Result<V, E>> + Send + 'static,
    {
        let permits = self.permits.clone();
        let label = key_label(key);
        async move {
            let queued_at = Instant::now();
            // 信号量从不 close，拿不到只可能是关停；那时直接加载，不新增失败路径。
            let _permit = permits.acquire_owned().await.ok();
            let waited = queued_at.elapsed();
            if waited > STATUS_QUEUE_LOG_THRESHOLD {
                tracing::debug!(
                    target: "git_status",
                    repo = %label,
                    waited_ms = waited.as_millis(),
                    "git_status 加载排队"
                );
            }
            load.await
        }
        .boxed()
        .shared()
    }

    /// 本次加载仍是该键的当前加载时才落定：成功写成新鲜结果，失败移除（下次重载）。
    /// 期间被失效过的，条目已不在或换了 id，结果直接丢弃。
    fn settle(&self, key: &str, id: u64, value: Option<&V>) {
        let mut inner = self.lock();
        let current = matches!(
            inner.entries.get(key),
            Some(Entry::Loading { id: current, .. }) if *current == id
        );
        if !current {
            return;
        }
        match value {
            Some(value) => {
                let ready = Entry::Ready {
                    at: Instant::now(),
                    value: value.clone(),
                };
                inner.entries.insert(key.to_string(), ready);
            }
            None => {
                inner.entries.remove(key);
            }
        }
    }

    /// 让与 `path` 相关的仓库失效：仓库根本身、包含它的仓库、它下面的子仓库。
    pub(crate) fn invalidate(&self, path: &Path) {
        let target = cache_key(&resolve_existing(path));
        self.lock()
            .entries
            .retain(|key, _| !is_related(key, &target));
    }

    pub(crate) fn invalidate_all(&self) {
        self.lock().entries.clear();
    }
}

static STATUS_CACHE: LazyLock<StatusCache<GitStatusResponse, GitStatusError>> =
    LazyLock::new(|| StatusCache::new(STATUS_CACHE_TTL, STATUS_LOAD_MAX_CONCURRENCY));

/// 全局 `git_status` 缓存。
pub(crate) fn global() -> &'static StatusCache<GitStatusResponse, GitStatusError> {
    &STATUS_CACHE
}

/// 某个路径（文件、目录或仓库根）上发生了写入：相关仓库的状态缓存作废。
pub fn invalidate(path: &Path) {
    STATUS_CACHE.invalidate(path);
}

/// 不知道影响了哪个仓库（如终端命令结束）：整体作废。
pub fn invalidate_all() {
    STATUS_CACHE.invalidate_all();
}

/// 已删除的文件无法 canonicalize：找最近一个存在的祖先规范化，再拼回剩余部分。
fn resolve_existing(path: &Path) -> PathBuf {
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    let mut current = path;
    loop {
        if let Ok(canonical) = current.canonicalize() {
            return rest
                .iter()
                .rev()
                .fold(canonical, |acc, part| acc.join(part));
        }
        match (current.parent(), current.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name);
                current = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// 比较用的键：去掉 verbatim 前缀、统一分隔符、去尾分隔符；Windows 不区分大小写。
fn cache_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(VERBATIM_UNC_PREFIX) {
        format!("{UNC_PREFIX}{rest}")
    } else {
        raw.strip_prefix(VERBATIM_PREFIX)
            .unwrap_or(&raw)
            .to_string()
    };
    let unified = stripped.replace('\\', "/");
    let trimmed = unified.trim_end_matches(SEPARATOR);
    if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn is_related(key: &str, target: &str) -> bool {
    key == target || is_inside(target, key) || is_inside(key, target)
}

fn is_inside(child: &str, parent: &str) -> bool {
    child
        .strip_prefix(parent)
        .is_some_and(|rest| rest.starts_with(SEPARATOR))
}

/// 日志里只记仓库目录名，不记完整路径。
fn key_label(key: &str) -> String {
    key.rsplit(SEPARATOR).next().unwrap_or_default().to_string()
}

#[cfg(test)]
#[path = "status_cache_tests.rs"]
mod tests;
