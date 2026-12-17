//! 版本裁剪：每个「对话 × 文件」目录最多留 `max_versions` 份。
//!
//! 策略：按版本号从新到旧保留前 `max_versions` 份，但最新的一份写前基线（`pre_write`）始终保留：
//! 它落在保留区外时换进来，挤掉保留区里最旧的一份。只有一份基线时它就是最早的基线，不会被裁；
//! 用户手改后又记了更新的基线，更早的基线才按新旧正常裁剪。

use std::path::Path;

use super::constants::{
    METADATA_FILE_EXT, PRE_WRITE_ACTION_NAME, SNAPSHOT_FILE_EXT, VERSION_METADATA_SUBDIR,
    VERSION_SNAPSHOTS_SUBDIR,
};
use super::listing::read_records;

pub(super) fn prune_versions(dir: &Path, max_versions: usize) {
    let mut ids = list_ids(dir);
    if ids.len() <= max_versions {
        return;
    }
    ids.sort_by(|a, b| b.cmp(a));
    let keep = ids_to_keep(&ids, &baseline_ids(dir), max_versions);
    for stale in ids.iter().filter(|id| !keep.contains(*id)) {
        let _ = std::fs::remove_file(
            dir.join(VERSION_SNAPSHOTS_SUBDIR)
                .join(format!("{stale}.{SNAPSHOT_FILE_EXT}")),
        );
        let _ = std::fs::remove_file(
            dir.join(VERSION_METADATA_SUBDIR)
                .join(format!("{stale}.{METADATA_FILE_EXT}")),
        );
    }
}

/// `newest_first` 已按从新到旧排序。
fn ids_to_keep(newest_first: &[String], baselines: &[String], max_versions: usize) -> Vec<String> {
    let mut keep: Vec<String> = newest_first.iter().take(max_versions).cloned().collect();
    if max_versions == 0 {
        return keep;
    }
    let missing_baseline = newest_first
        .iter()
        .find(|id| baselines.contains(*id))
        .filter(|latest| !keep.contains(*latest));
    if let Some(latest) = missing_baseline {
        keep.pop();
        keep.push(latest.clone());
    }
    keep
}

fn baseline_ids(dir: &Path) -> Vec<String> {
    read_records(&dir.join(VERSION_METADATA_SUBDIR), false)
        .unwrap_or_default()
        .into_iter()
        .filter(|record| record.action_name == PRE_WRITE_ACTION_NAME)
        .map(|record| record.version_id)
        .collect()
}

pub(super) fn list_ids(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir.join(VERSION_METADATA_SUBDIR))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            entry
                .path()
                .file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::ids_to_keep;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn older_baseline_is_pruned_when_a_newer_one_is_kept() {
        let newest_first = ids(&["5", "4", "3", "2", "1"]);
        let keep = ids_to_keep(&newest_first, &ids(&["4", "1"]), 3);
        assert_eq!(keep, ids(&["5", "4", "3"]));
    }

    #[test]
    fn swaps_in_latest_baseline_when_window_has_none() {
        let newest_first = ids(&["5", "4", "3", "2", "1"]);
        let keep = ids_to_keep(&newest_first, &ids(&["2", "1"]), 3);
        assert_eq!(keep, ids(&["5", "4", "2"]));
    }

    #[test]
    fn only_baseline_survives_even_when_oldest() {
        let newest_first = ids(&["5", "4", "3", "2", "1"]);
        let keep = ids_to_keep(&newest_first, &ids(&["1"]), 3);
        assert_eq!(keep, ids(&["5", "4", "1"]));
    }

    #[test]
    fn plain_newest_when_no_baseline() {
        let newest_first = ids(&["3", "2", "1"]);
        assert_eq!(ids_to_keep(&newest_first, &[], 2), ids(&["3", "2"]));
    }
}
