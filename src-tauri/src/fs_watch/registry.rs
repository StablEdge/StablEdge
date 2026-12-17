//! 窗口 → 监听根的登记表。
//!
//! 只监听每个窗口当前活跃的工作区：前端切换工作区时用新的根列表整体替换，旧根的
//! 监听随之释放（暂停）；切回来时重新建立，期间漏掉的变化由前端 34-3 的切换校准补上。
//! 数量受单窗口 / 全局上限约束，超出的根直接跳过，前端照原方式刷新。

use std::collections::HashMap;
use std::path::Path;

use super::constants::LOG_TARGET;
use super::types::FsWatchStatus;
use super::worker::WatchHandle;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub per_window: usize,
    pub total: usize,
}

/// 建立单个根监听的方式；生产环境是 [`super::worker::spawn`]，测试里换成假的。
pub trait Spawner {
    fn spawn(&self, label: &str, root: &str) -> Result<WatchHandle, String>;
}

#[derive(Default)]
pub struct Registry {
    windows: HashMap<String, Vec<(String, WatchHandle)>>,
}

impl Registry {
    fn active_total(&self, except: &str) -> usize {
        self.windows
            .iter()
            .filter(|(label, _)| label.as_str() != except)
            .map(|(_, roots)| roots.iter().filter(|(_, h)| !h.is_dead()).count())
            .sum()
    }

    /// 用 `roots` 整体替换某窗口的监听。已在监听且还活着的根原样保留，不重建。
    pub fn replace(
        &mut self,
        label: &str,
        roots: Vec<String>,
        limits: Limits,
        spawner: &dyn Spawner,
    ) -> FsWatchStatus {
        let mut previous = self.windows.remove(label).unwrap_or_default();
        let others = self.active_total(label);
        let mut kept: Vec<(String, WatchHandle)> = Vec::new();
        let mut skipped = Vec::new();
        for root in dedup(roots) {
            let within_limits =
                kept.len() < limits.per_window && others + kept.len() < limits.total;
            if !within_limits {
                tracing::warn!(target: LOG_TARGET, "监听数已达上限，跳过: {root}");
                skipped.push(root);
                continue;
            }
            if let Some(index) = previous
                .iter()
                .position(|(r, h)| *r == root && !h.is_dead())
            {
                kept.push(previous.swap_remove(index));
                continue;
            }
            match spawner.spawn(label, &root) {
                Ok(handle) => kept.push((root, handle)),
                Err(error) => {
                    tracing::warn!(target: LOG_TARGET, "无法监听 {root}，降级为手动刷新: {error}");
                    skipped.push(root);
                }
            }
        }
        // 没被保留的旧句柄在这里丢弃，监听随之停止。
        drop(previous);
        let watching = kept.iter().map(|(root, _)| root.clone()).collect();
        if !kept.is_empty() {
            self.windows.insert(label.to_string(), kept);
        }
        FsWatchStatus {
            enabled: true,
            watching,
            skipped,
        }
    }

    /// 窗口关闭或开关关闭：释放它的全部监听。
    pub fn forget(&mut self, label: &str) -> bool {
        self.windows.remove(label).is_some()
    }

    /// 已因出错停下的监听，从表里清掉，腾出名额。
    pub fn prune_dead(&mut self) {
        for roots in self.windows.values_mut() {
            roots.retain(|(_, handle)| !handle.is_dead());
        }
        self.windows.retain(|_, roots| !roots.is_empty());
    }

    #[cfg(test)]
    pub fn watching(&self, label: &str) -> Vec<String> {
        self.windows
            .get(label)
            .map(|roots| roots.iter().map(|(root, _)| root.clone()).collect())
            .unwrap_or_default()
    }
}

/// 去重并去掉嵌在另一个根里面的根：外层根是递归监听，内层再监听一遍只会重复推送。
fn dedup(roots: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for root in roots {
        if root.is_empty() || out.contains(&root) {
            continue;
        }
        let inside_existing = out.iter().any(|other| Path::new(&root).starts_with(other));
        if inside_existing {
            continue;
        }
        out.retain(|other| !Path::new(other).starts_with(&root));
        out.push(root);
    }
    out
}
