//! 一次快照新增 / 改动的字节数上限（0.4.5 §十 S2）。
//!
//! 和 [`MAX_NEW_FILES`] 一起拦住漏排除的大目录：文件数不多、但每个都不小（素材、数据集、模型）时
//! 文件数上限拦不住。超过 [`MAX_FILE_BYTES`] 的单个文件本来就自动排除，不计入。
//! 统计到超限立刻停：不必为了报错把整个项目读一遍。超限报 0.4.4 起的 `shadow_too_large`，不新增错误码。
//! 这里只管单次快照；整条快照链的累计大小由每日回收的提醒阈值兜底（`shadow_gc.rs`）。
//!
//! [`MAX_NEW_FILES`]: super::shadow::MAX_NEW_FILES

use std::collections::HashMap;
use std::path::Path;

use super::super::WorktreeError;
use super::shadow::ERROR_SHADOW_TOO_LARGE;
use super::shadow_rules::MAX_FILE_BYTES;

/// 一次快照要读进对象库的字节数上限。
pub(super) const MAX_SNAPSHOT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 超限时列出字节数最多的几个顶层目录。
const TOP_BYTE_DIRS_SHOWN: usize = 5;
const SEPARATOR: char = '/';
const ROOT_FILES_LABEL: &str = "(项目根)";
const LIST_JOINER: &str = "、";
const UNITS: [&str; 4] = ["B", "KiB", "MiB", "GiB"];
const UNIT_STEP: f64 = 1024.0;

/// 字节数写成人看的形式（`1.5 GiB`）。
pub(super) fn human_bytes(bytes: u64) -> String {
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= UNIT_STEP && unit + 1 < UNITS.len() {
        value /= UNIT_STEP;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} {}", UNITS[0])
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

fn top_dir(path: &str) -> &str {
    path.split_once(SEPARATOR)
        .map_or(ROOT_FILES_LABEL, |(dir, _)| dir)
}

/// 按 `(路径, 字节数)` 逐个累加，超过 `cap` 时立即停下返回错误。嵌套仓库（以 `/` 结尾）与
/// 超过单文件上限的文件不计。
pub(super) fn check_bytes_with(
    sizes: impl IntoIterator<Item = (String, u64)>,
    cap: u64,
) -> Result<u64, WorktreeError> {
    let mut total: u64 = 0;
    let mut by_dir: HashMap<String, u64> = HashMap::new();
    for (path, size) in sizes {
        if path.ends_with(SEPARATOR) || size > MAX_FILE_BYTES {
            continue;
        }
        total = total.saturating_add(size);
        *by_dir.entry(top_dir(&path).to_string()).or_default() += size;
        if total > cap {
            return Err(too_large(total, cap, by_dir));
        }
    }
    Ok(total)
}

fn too_large(total: u64, cap: u64, by_dir: HashMap<String, u64>) -> WorktreeError {
    let mut ranked: Vec<(String, u64)> = by_dir.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let dirs = ranked
        .into_iter()
        .take(TOP_BYTE_DIRS_SHOWN)
        .map(|(dir, bytes)| format!("{dir}/（{}）", human_bytes(bytes)))
        .collect::<Vec<_>>()
        .join(LIST_JOINER);
    WorktreeError::new(
        ERROR_SHADOW_TOO_LARGE,
        format!(
            "这次快照要读进的文件已超过 {}（统计到超限即停，实际不少于此；上限 {}），多半是素材、数据或产物目录没排除。占用最多的目录：{dirs}。请用户在设置 → Agent → 影子仓库排除规则里补上",
            human_bytes(total),
            human_bytes(cap)
        ),
    )
}

/// 读项目里这些候选文件的大小（不跟符号链接），累加到超过 [`MAX_SNAPSHOT_BYTES`] 就停。
pub(super) fn check_bytes(project: &Path, candidates: &[String]) -> Result<u64, WorktreeError> {
    let sizes = candidates.iter().map(|path| {
        let size = std::fs::symlink_metadata(project.join(path)).map_or(0, |m| m.len());
        (path.clone(), size)
    });
    check_bytes_with(sizes, MAX_SNAPSHOT_BYTES)
}
