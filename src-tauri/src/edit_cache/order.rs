//! 改动列表的排序键（11-23）。
//!
//! 原来只按标记文件的修改时间排：紧挨着记录的两个文件修改时间可能完全相同（Linux 容器里
//! 200 对有 187～189 对到纳秒都一样），Agent 几毫秒内先后改的两个文件在列表里会颠倒。
//! 现在首次记录时另写一个本进程内严格递增的键；升级前没有键的记录退回标记的修改时间，
//! 再相同时由调用方按路径排，先后总是确定的。

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::constants::ORDER_FILE;

static LAST_KEY: AtomicU64 = AtomicU64::new(0);

/// 自 UNIX 纪元的纳秒数；早于纪元记 0，超出 `u64` 记最大值。
fn nanos(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_nanos()).unwrap_or(u64::MAX))
}

/// 下一个键：当前时间的纳秒数，不大于上一个键时取上一个 + 1。与旧记录的修改时间同一量纲。
fn next_key() -> u64 {
    let now = nanos(SystemTime::now());
    let mut key = now;
    let _ = LAST_KEY.fetch_update(Ordering::AcqRel, Ordering::Acquire, |last| {
        key = now.max(last.saturating_add(1));
        Some(key)
    });
    key
}

/// 首次记录时调用：在标记落盘之前写下排序键。
pub(super) fn record(dir: &Path) -> std::io::Result<()> {
    std::fs::write(dir.join(ORDER_FILE), next_key().to_string())
}

/// 记录的排序键；没有键（升级前的记录）或读不出时用标记的修改时间。
pub(super) fn read(dir: &Path, recorded_at: SystemTime) -> u64 {
    std::fs::read_to_string(dir.join(ORDER_FILE))
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or_else(|| nanos(recorded_at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit_cache::constants::CREATED_MARKER;
    use crate::edit_cache::{cache_dir_for, changes::list_changes, snapshot_before_write};
    use std::collections::HashSet;
    use std::path::PathBuf;

    #[test]
    fn keys_strictly_increase_across_threads() {
        let handles: Vec<_> = (0..8)
            .map(|_| std::thread::spawn(|| (0..500).map(|_| next_key()).collect::<Vec<_>>()))
            .collect();
        let mut all = HashSet::new();
        for handle in handles {
            let keys = handle.join().unwrap();
            assert!(keys.windows(2).all(|w| w[0] < w[1]));
            all.extend(keys);
        }
        assert_eq!(all.len(), 8 * 500);
    }

    /// 在 `work` 下按给定顺序新建文件，再把各自新建标记的修改时间拉成同一刻（模拟纳秒相同）。
    fn create_with_same_mtime(user: &Path, work: &Path, names: &[&str]) -> Vec<PathBuf> {
        let paths: Vec<PathBuf> = names.iter().map(|n| work.join(n)).collect();
        for path in &paths {
            snapshot_before_write(user, "t1", path).unwrap();
            std::fs::write(path, "x\n").unwrap();
        }
        let same = SystemTime::now();
        for path in &paths {
            let marker = cache_dir_for(user, "t1", path).join(CREATED_MARKER);
            let file = std::fs::File::options().write(true).open(marker).unwrap();
            file.set_modified(same).unwrap();
        }
        paths
    }

    fn listed_names(user: &Path) -> Vec<String> {
        list_changes(user, "t1")
            .into_iter()
            .map(|c| {
                Path::new(&c.path)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect()
    }

    #[test]
    fn same_mtime_lists_in_record_order_not_path_order() {
        let tmp = tempfile::tempdir().unwrap();
        let (user, work) = (tmp.path().join("user"), tmp.path().join("work"));
        std::fs::create_dir_all(&work).unwrap();
        create_with_same_mtime(&user, &work, &["z.txt", "a.txt", "m.txt"]);
        assert_eq!(listed_names(&user), ["z.txt", "a.txt", "m.txt"]);
    }

    #[test]
    fn legacy_records_without_a_key_fall_back_to_mtime_then_path() {
        let tmp = tempfile::tempdir().unwrap();
        let (user, work) = (tmp.path().join("user"), tmp.path().join("work"));
        std::fs::create_dir_all(&work).unwrap();
        let paths = create_with_same_mtime(&user, &work, &["z.txt", "a.txt"]);
        for path in &paths {
            std::fs::remove_file(cache_dir_for(&user, "t1", path).join(ORDER_FILE)).unwrap();
        }
        assert_eq!(listed_names(&user), ["a.txt", "z.txt"]);
        let dir = cache_dir_for(&user, "t1", &paths[1]);
        let at = std::fs::metadata(dir.join(CREATED_MARKER))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(read(&dir, at), nanos(at));
    }
}
