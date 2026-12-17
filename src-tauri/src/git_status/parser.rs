//! `git status --porcelain=v1 -z` 输出解析。
//!
//! NUL 分隔记录，每条形如 `XY<SP><path>`；重命名 / 复制（X 或 Y 为 `R`/`C`）
//! 额外占用**下一条** NUL 字段作为原路径（在 `-z` 下 `->` 被拆为独立字段），
//! 这里取目标路径、跳过原路径。路径相对仓库根，拼成绝对路径返回，前端不做
//! 路径拼接。

use std::path::Path;

use super::constants;
use super::{GitChange, GitChangeKind};

/// 把 porcelain `-z` 字节流解析为变更列表（绝对路径）。
///
/// best-effort：无法识别的字段（长度不足 / 空）直接跳过，不整体失败。
pub fn parse_porcelain_z(repo_root: &Path, stdout: &[u8]) -> Vec<GitChange> {
    let fields: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    let mut changes = Vec::new();
    let mut i = 0;
    while i < fields.len() {
        let field = fields[i];
        if field.len() < constants::PORCELAIN_MIN_FIELD_LEN {
            i += 1;
            continue;
        }
        let x = field[0];
        let y = field[1];
        let path_bytes = &field[constants::PORCELAIN_MIN_FIELD_LEN..];

        if is_rename_or_copy(x, y) {
            // 目标路径在本字段，原路径在下一字段：跳过原路径，避免误当成新条目。
            i += 1;
        }

        let rel = String::from_utf8_lossy(path_bytes);
        let abs = repo_root.join(rel.as_ref());
        let status = classify(x, y);
        let mtime_ms =
            if status == GitChangeKind::Deleted || changes.len() >= constants::MTIME_MAX_FILES {
                None
            } else {
                mtime_ms(&abs)
            };
        changes.push(GitChange {
            path: abs.to_string_lossy().to_string(),
            status,
            mtime_ms,
        });
        i += 1;
    }
    changes
}

/// porcelain `-z` 里处于未合并（冲突）状态的文件（绝对路径）。
pub fn parse_unmerged_z(repo_root: &Path, stdout: &[u8]) -> Vec<String> {
    let fields: Vec<&[u8]> = stdout.split(|&b| b == 0).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < fields.len() {
        let field = fields[i];
        i += 1;
        if field.len() < constants::PORCELAIN_MIN_FIELD_LEN {
            continue;
        }
        let (x, y) = (field[0], field[1]);
        if is_rename_or_copy(x, y) {
            i += 1;
        }
        if is_unmerged(x, y) {
            let rel = String::from_utf8_lossy(&field[constants::PORCELAIN_MIN_FIELD_LEN..]);
            out.push(repo_root.join(rel.as_ref()).to_string_lossy().to_string());
        }
    }
    out
}

/// 读不到元数据（已删除、无权限）时为 `None`，不影响状态本身。
fn mtime_ms(path: &Path) -> Option<u64> {
    let modified = std::fs::symlink_metadata(path).ok()?.modified().ok()?;
    let elapsed = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

fn is_unmerged(x: u8, y: u8) -> bool {
    x == constants::STATUS_UNMERGED
        || y == constants::STATUS_UNMERGED
        || constants::UNMERGED_BOTH.contains(&[x, y])
}

fn is_rename_or_copy(x: u8, y: u8) -> bool {
    matches!(x, constants::STATUS_RENAMED | constants::STATUS_COPIED)
        || matches!(y, constants::STATUS_RENAMED | constants::STATUS_COPIED)
}

/// XY 两位状态映射到前端关心的粗粒度类别。优先级：未跟踪 > 重命名/复制 >
/// 删除 > 新增 > 其它（修改）。当前 UI 仅以"是否有改动"驱动 diff 圆点，
/// 类别用于未来细化与可观测。
fn classify(x: u8, y: u8) -> GitChangeKind {
    if x == constants::STATUS_UNTRACKED || y == constants::STATUS_UNTRACKED {
        return GitChangeKind::Untracked;
    }
    if is_rename_or_copy(x, y) {
        return GitChangeKind::Renamed;
    }
    if x == constants::STATUS_DELETED || y == constants::STATUS_DELETED {
        return GitChangeKind::Deleted;
    }
    if x == constants::STATUS_ADDED || y == constants::STATUS_ADDED {
        return GitChangeKind::Added;
    }
    GitChangeKind::Modified
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn root() -> PathBuf {
        PathBuf::from("/repo")
    }

    fn paths(changes: &[GitChange]) -> Vec<String> {
        changes.iter().map(|c| c.path.replace('\\', "/")).collect()
    }

    #[test]
    fn parses_modified_added_deleted_untracked() {
        // " M a.txt", "A  b.txt", " D c.txt", "?? d.txt"（NUL 分隔）。
        let stdout = b" M a.txt\0A  b.txt\0 D c.txt\0?? d.txt\0";
        let changes = parse_porcelain_z(&root(), stdout);
        assert_eq!(
            paths(&changes),
            vec!["/repo/a.txt", "/repo/b.txt", "/repo/c.txt", "/repo/d.txt"]
        );
        assert_eq!(changes[0].status, GitChangeKind::Modified);
        assert_eq!(changes[1].status, GitChangeKind::Added);
        assert_eq!(changes[2].status, GitChangeKind::Deleted);
        assert_eq!(changes[3].status, GitChangeKind::Untracked);
    }

    #[test]
    fn rename_consumes_origin_field() {
        // "R  new.txt\0old.txt\0 M other.txt\0"：原路径 old.txt 必须被跳过，
        // 不能当成独立条目；other.txt 正常解析。
        let stdout = b"R  new.txt\0old.txt\0 M other.txt\0";
        let changes = parse_porcelain_z(&root(), stdout);
        assert_eq!(paths(&changes), vec!["/repo/new.txt", "/repo/other.txt"]);
        assert_eq!(changes[0].status, GitChangeKind::Renamed);
        assert_eq!(changes[1].status, GitChangeKind::Modified);
    }

    #[test]
    fn copy_consumes_origin_field() {
        let stdout = b"C  copy.txt\0src.txt\0";
        let changes = parse_porcelain_z(&root(), stdout);
        assert_eq!(paths(&changes), vec!["/repo/copy.txt"]);
        assert_eq!(changes[0].status, GitChangeKind::Renamed);
    }

    #[test]
    fn empty_output_yields_no_changes() {
        assert!(parse_porcelain_z(&root(), b"").is_empty());
        assert!(parse_porcelain_z(&root(), b"\0").is_empty());
    }

    #[test]
    fn skips_too_short_fields() {
        // "M" 单字符不足以构成 XY+空格+路径，跳过；正常条目仍解析。
        let stdout = b"M\0 M ok.txt\0";
        let changes = parse_porcelain_z(&root(), stdout);
        assert_eq!(paths(&changes), vec!["/repo/ok.txt"]);
    }

    #[test]
    fn unmerged_entries_are_listed() {
        let stdout = b"UU a.txt\0 M b.txt\0AA c.txt\0DD d.txt\0UD e.txt\0A  f.txt\0";
        let conflicts: Vec<String> = parse_unmerged_z(&root(), stdout)
            .into_iter()
            .map(|p| p.replace('\\', "/"))
            .collect();
        assert_eq!(
            conflicts,
            vec!["/repo/a.txt", "/repo/c.txt", "/repo/d.txt", "/repo/e.txt"]
        );
    }

    #[test]
    fn mtime_is_read_for_existing_files_only() {
        let dir = std::env::temp_dir().join(format!("git-status-mtime-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), b"x").unwrap();
        let stdout = b" M a.txt\0 D a.txt\0?? missing.txt\0";
        let changes = parse_porcelain_z(&dir, stdout);
        assert!(changes[0].mtime_ms.is_some_and(|ms| ms > 0));
        assert_eq!(changes[1].mtime_ms, None, "deleted entries never stat");
        assert_eq!(changes[2].mtime_ms, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn path_with_spaces_is_preserved() {
        let stdout = b" M dir/a b c.txt\0";
        let changes = parse_porcelain_z(&root(), stdout);
        assert_eq!(paths(&changes), vec!["/repo/dir/a b c.txt"]);
    }
}
