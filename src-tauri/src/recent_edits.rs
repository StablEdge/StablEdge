//! 最近写盘的文件（新的在前），供 Agent 请求的 head `recent_edits` 键使用。
//!
//! 用户在应用内保存、Agent 经安全网关写入都在这里登记，只记路径、不记内容，
//! 进程内保存，重启即清空。是否属于当前项目、取前几个由 Sidecar 按本轮 scope 判断，
//! 所以这里跨项目共用一份。

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

/// 保留的条数；Sidecar 只取当前项目内的前 3 个，多留一些给其它项目。
const CAPACITY: usize = 32;

fn entries() -> &'static Mutex<VecDeque<String>> {
    static ENTRIES: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();
    ENTRIES.get_or_init(|| Mutex::new(VecDeque::with_capacity(CAPACITY)))
}

/// 登记一次写入；同一路径只保留最新的一条。
pub(crate) fn record(path: &str) {
    let path = path.trim();
    if path.is_empty() {
        return;
    }
    // 写盘的统一登记点：顺带作废所在仓库的 git 状态缓存，文件树徽标不会滞后。
    crate::git_status::status_cache::invalidate(std::path::Path::new(path));
    let mut entries = entries().lock().unwrap_or_else(|e| e.into_inner());
    entries.retain(|existing| existing != path);
    entries.push_front(path.to_owned());
    entries.truncate(CAPACITY);
}

/// 新的在前。
pub(crate) fn snapshot() -> Vec<String> {
    let entries = entries().lock().unwrap_or_else(|e| e.into_inner());
    entries.iter().cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_first_without_duplicates() {
        let marker = format!("/tmp/recent-edits-{}", uuid::Uuid::new_v4());
        let (a, b) = (format!("{marker}/a.rs"), format!("{marker}/b.rs"));
        record(&a);
        record(&b);
        record(&a);
        record("  ");

        let ours: Vec<String> = snapshot()
            .into_iter()
            .filter(|path| path.starts_with(&marker))
            .collect();
        assert_eq!(ours, vec![a, b]);
        assert!(snapshot().len() <= CAPACITY);
    }
}
