//! 在途检索的取消注册表（进程内单例，不依赖 `AppState`——检索并发控制是
//! 纯运行时状态，不需要跟随用户身份/工作区生命周期显式挂载）。
//!
//! 规则（需求 §6）：同一工作区新开一次检索，自动取消该工作区上一次仍在途
//! 的检索。取消信号用 `tokio::sync::watch` 广播，检索循环用 `select!` 立即响应，
//! 不需要轮询。

use std::collections::HashMap;
use std::sync::OnceLock;
use tokio::sync::{watch, Mutex};

struct RegistryInner {
    /// `search_id` → 取消信号发送端。
    by_search_id: HashMap<String, watch::Sender<bool>>,
    /// 工作区 key → 该工作区当前在途的 `search_id`（用于"新检索取消旧检索"）。
    by_workspace: HashMap<String, String>,
}

pub struct SearchRegistry {
    inner: Mutex<RegistryInner>,
}

fn global() -> &'static SearchRegistry {
    static INSTANCE: OnceLock<SearchRegistry> = OnceLock::new();
    INSTANCE.get_or_init(|| SearchRegistry {
        inner: Mutex::new(RegistryInner {
            by_search_id: HashMap::new(),
            by_workspace: HashMap::new(),
        }),
    })
}

/// 注册一次新检索：若该工作区已有在途检索，先发出取消信号。返回本次检索的
/// 取消信号接收端，调用方在读取循环里 `select!` 之。
pub async fn start(workspace_key: &str, search_id: &str) -> watch::Receiver<bool> {
    let registry = global();
    let mut inner = registry.inner.lock().await;

    if let Some(prev_id) = inner.by_workspace.get(workspace_key).cloned() {
        if let Some(prev_tx) = inner.by_search_id.get(&prev_id) {
            let _ = prev_tx.send(true);
        }
    }

    let (tx, rx) = watch::channel(false);
    inner.by_search_id.insert(search_id.to_string(), tx);
    inner
        .by_workspace
        .insert(workspace_key.to_string(), search_id.to_string());
    rx
}

/// 结束一次检索（正常完成 / 出错都应调用），清理注册表条目。
pub async fn finish(workspace_key: &str, search_id: &str) {
    let registry = global();
    let mut inner = registry.inner.lock().await;
    inner.by_search_id.remove(search_id);
    if inner.by_workspace.get(workspace_key).map(String::as_str) == Some(search_id) {
        inner.by_workspace.remove(workspace_key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn starting_new_search_cancels_previous_on_same_workspace() {
        let rx1 = start("ws:a", "search-1").await;
        let _rx2 = start("ws:a", "search-2").await;

        assert!(*rx1.borrow(), "previous search's cancel signal must flip");

        finish("ws:a", "search-1").await;
        finish("ws:a", "search-2").await;
    }

    #[tokio::test]
    async fn different_workspaces_do_not_cancel_each_other() {
        let rx1 = start("ws:b1", "search-3").await;
        let _rx2 = start("ws:b2", "search-4").await;

        assert!(!*rx1.borrow());

        finish("ws:b1", "search-3").await;
        finish("ws:b2", "search-4").await;
    }
}
