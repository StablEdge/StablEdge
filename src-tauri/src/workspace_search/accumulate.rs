//! 按文件聚合命中的共享累加器：本地 rg 流式引擎、远端 rg 引擎、SFTP 兜底
//! 遍历三处都用同一套"按 path 分组 + 命中/文件数上限"规则，避免限流口径
//! 在三个分支里各写一份而逐渐漂移。

use super::constants::{DEFAULT_LIMIT, MAX_FILES, MAX_LIMIT};
#[cfg(feature = "gui")]
use super::types::WorkspaceSearchResult;
use super::types::{WorkspaceSearchFileGroup, WorkspaceSearchMatch};
use std::collections::HashMap;

/// 把请求的 `limit`（`0` = 未指定）夹到 `[1, MAX_LIMIT]`。
pub fn effective_limit(requested: u32) -> u32 {
    if requested == 0 {
        DEFAULT_LIMIT
    } else {
        requested.min(MAX_LIMIT)
    }
}

pub struct FileAccumulator {
    by_path: HashMap<String, usize>,
    groups: Vec<WorkspaceSearchFileGroup>,
    match_count: u32,
}

impl FileAccumulator {
    pub fn new() -> Self {
        Self {
            by_path: HashMap::new(),
            groups: Vec::new(),
            match_count: 0,
        }
    }

    /// 只有图形版的本地 / 远端 rg 引擎读。
    #[cfg(feature = "gui")]
    pub fn match_count(&self) -> u32 {
        self.match_count
    }

    /// 追加一批同文件的命中；返回 `true` 表示已达到某个上限，调用方应停止继续读取。
    pub fn push(&mut self, path: &str, matches: Vec<WorkspaceSearchMatch>, limit: u32) -> bool {
        let idx = match self.by_path.get(path) {
            Some(&idx) => idx,
            None => {
                if self.groups.len() >= MAX_FILES {
                    return true;
                }
                let idx = self.groups.len();
                self.groups.push(WorkspaceSearchFileGroup {
                    path: path.to_string(),
                    matches: Vec::new(),
                });
                self.by_path.insert(path.to_string(), idx);
                idx
            }
        };
        self.match_count += matches.len() as u32;
        self.groups[idx].matches.extend(matches);
        self.match_count >= limit
    }

    /// 按文件分组的命中（Security Gateway 远端检索的 SFTP 兜底只要这个）。
    pub fn into_groups(self) -> Vec<WorkspaceSearchFileGroup> {
        self.groups
    }

    /// 拼成图形版检索命令的响应。
    #[cfg(feature = "gui")]
    pub fn into_result(
        self,
        search_id: String,
        status: &'static str,
        degraded: bool,
    ) -> WorkspaceSearchResult {
        WorkspaceSearchResult {
            search_id,
            status: status.to_string(),
            degraded,
            files: self.groups,
            match_count: self.match_count,
        }
    }
}

impl Default for FileAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_match(path: &str) -> WorkspaceSearchMatch {
        WorkspaceSearchMatch {
            path: path.to_string(),
            line: 1,
            column: 1,
            end_column: 2,
            preview: "x".into(),
            match_text: "x".into(),
        }
    }

    #[test]
    fn effective_limit_uses_default_when_zero() {
        assert_eq!(effective_limit(0), DEFAULT_LIMIT);
    }

    #[test]
    fn effective_limit_clamps_to_max() {
        assert_eq!(effective_limit(u32::MAX), MAX_LIMIT);
    }

    #[test]
    fn effective_limit_passes_through_valid_value() {
        assert_eq!(effective_limit(7), 7);
    }

    #[cfg(feature = "gui")]
    #[test]
    fn accumulator_stops_when_limit_reached() {
        let mut acc = FileAccumulator::new();
        assert!(!acc.push("a.rs", vec![sample_match("a.rs")], 2));
        assert!(acc.push("a.rs", vec![sample_match("a.rs")], 2));
        assert_eq!(acc.match_count(), 2);
    }

    #[test]
    fn into_groups_keeps_per_file_order() {
        let mut acc = FileAccumulator::new();
        acc.push("b.rs", vec![sample_match("b.rs")], 100);
        acc.push("a.rs", vec![sample_match("a.rs")], 100);
        acc.push("b.rs", vec![sample_match("b.rs")], 100);
        let groups = acc.into_groups();
        let paths: Vec<_> = groups.iter().map(|g| g.path.as_str()).collect();
        assert_eq!(paths, ["b.rs", "a.rs"]);
        assert_eq!(groups[0].matches.len(), 2);
    }

    #[test]
    fn accumulator_groups_matches_by_path() {
        let mut acc = FileAccumulator::new();
        acc.push("a.rs", vec![sample_match("a.rs")], 100);
        acc.push("a.rs", vec![sample_match("a.rs")], 100);
        assert_eq!(acc.groups.len(), 1);
        assert_eq!(acc.groups[0].matches.len(), 2);
    }
}
