//! sidecar 上报的运行中子代理（`direct` 可写、只读子代理），供 [`super::activity`] 判断占用。
//!
//! 沙箱子代理在槽位里，由宿主的工作树登记表直接查到，不进这里。登记表只在内存，重启即清空；
//! 注销由 sidecar 在派发结束时完成（含取消与异常，`finally` 里注销）。设计见
//! 《子代理状态与组合方案》§2.4.7「运行占用登记」。
//!
//! 图形版与纯终端宿主都真实登记：终端桥的 `git.*`（切分支 / 拉取 / 关工作树）与图形版状态栏
//! 做同一道占用检查（[`units`]），终端里跑的子代理也要挡得住（方案 C 支10a）。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use super::activity::{ActivityKind, RunningUnit};

/// 同时登记的上限：远大于子代理并发上限，只防 sidecar 漏注销时无限增长。
const MAX_ENTRIES: usize = 256;

#[derive(Clone)]
struct Entry {
    thread_id: String,
    roots: Vec<PathBuf>,
}

fn table() -> &'static Mutex<HashMap<String, Entry>> {
    static TABLE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    TABLE.get_or_init(Default::default)
}

/// 登记（同一 worker 再登记即覆盖）。超过上限时拒绝，返回 `false`。
pub fn register(worker_id: &str, thread_id: &str, roots: Vec<PathBuf>) -> bool {
    let mut table = table().lock().expect("subagent activity poisoned");
    if !table.contains_key(worker_id) && table.len() >= MAX_ENTRIES {
        return false;
    }
    table.insert(
        worker_id.to_string(),
        Entry {
            thread_id: thread_id.to_string(),
            roots,
        },
    );
    true
}

/// 注销；返回是否登记过。
pub fn unregister(worker_id: &str) -> bool {
    table()
        .lock()
        .expect("subagent activity poisoned")
        .remove(worker_id)
        .is_some()
}

/// 当前登记的执行单元；`scope_id` 为 worker id。
pub fn units() -> Vec<RunningUnit> {
    table()
        .lock()
        .expect("subagent activity poisoned")
        .iter()
        .map(|(worker_id, entry)| RunningUnit {
            kind: ActivityKind::Subagent,
            thread_id: entry.thread_id.clone(),
            scope_id: Some(worker_id.clone()),
            exec_roots: entry.roots.clone(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 两种构建都真实登记：注销第二次返回 `false`（纯终端下原先恒为 `true`）。
    #[test]
    fn register_replace_and_unregister() {
        let id = "worker-activity-test";
        assert!(register(id, "t1", vec![PathBuf::from("/a")]));
        assert!(register(id, "t1", vec![PathBuf::from("/b")]));
        let mine: Vec<_> = units()
            .into_iter()
            .filter(|u| u.scope_id.as_deref() == Some(id))
            .collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].exec_roots, vec![PathBuf::from("/b")]);
        assert_eq!(mine[0].kind, ActivityKind::Subagent);
        assert!(unregister(id));
        assert!(!unregister(id));
    }
}
