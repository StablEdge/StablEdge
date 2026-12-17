//! 项目重定位（0.4.7，接口-A §5.2）：改动缓存跟着项目根换位置。
//!
//! 条目目录 `{edits}/{thread}/{hash}` 的名字是被改文件规范化绝对路径的哈希，旁注 `origin.txt`
//! 记原路径。旁注落在旧根下的条目：先把目录改名为新路径的哈希，再改写旁注；最后按对话重建
//! 进程内索引（`pending_index`：先 `forget_thread` 再逐条 `note_entry`）。
//!
//! 幂等、可续做：改名后中断，旁注仍是旧路径，重跑时算出的新名字就是当前名字，只补写旁注；
//! 旁注改完的不再匹配旧根。新名字已被占用（同一文件在新位置已另有记录）时不动这一条，记 warning。

use std::path::{Path, PathBuf};

use super::constants::{EDITS_SUBDIR, ORIGIN_FILE};
use super::{is_single_segment, pending_index, source_dir_name};
use crate::security::path_norm::{external_string, rebase_under};
use crate::state::paths::CACHE;

/// 一次改写的结果：改了几条、哪些没改成。
#[derive(Debug, Default)]
pub struct RelocatedEdits {
    pub rewritten: u64,
    pub warnings: Vec<String>,
}

fn raw_origin(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join(ORIGIN_FILE)).ok()?;
    Some(raw.trim().to_owned())
}

/// 一个条目：旁注在旧根下就改名 + 改旁注；返回是否改了。
fn relocate_entry(
    thread_dir: &Path,
    dir: PathBuf,
    old_root: &Path,
    new_root: &Path,
) -> Result<bool, String> {
    let Some(origin) = raw_origin(&dir) else {
        return Ok(false);
    };
    let Some(next) = rebase_under(Path::new(&origin), old_root, new_root) else {
        return Ok(false);
    };
    let name = source_dir_name(&next);
    let mut target = dir.clone();
    if dir.file_name().and_then(|n| n.to_str()) != Some(name.as_str()) {
        target = thread_dir.join(&name);
        if target.exists() {
            return Err(format!(
                "edit cache entry {} collides with {}",
                dir.display(),
                target.display()
            ));
        }
        std::fs::rename(&dir, &target)
            .map_err(|error| format!("rename edit cache entry {}: {error}", dir.display()))?;
    }
    std::fs::write(target.join(ORIGIN_FILE), external_string(&next))
        .map_err(|error| format!("write edit cache origin {}: {error}", target.display()))?;
    Ok(true)
}

/// 这些对话的改动缓存里，原路径落在旧根下的条目搬到新根的寻址下。
pub fn relocate_threads(
    user_root: &Path,
    thread_ids: &[String],
    old_root: &Path,
    new_root: &Path,
) -> RelocatedEdits {
    let root = user_root.join(CACHE).join(EDITS_SUBDIR);
    let mut done = RelocatedEdits::default();
    for thread_id in thread_ids.iter().filter(|id| is_single_segment(id)) {
        let thread_dir = root.join(thread_id);
        let Ok(entries) = std::fs::read_dir(&thread_dir) else {
            continue;
        };
        let dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        for dir in dirs {
            match relocate_entry(&thread_dir, dir, old_root, new_root) {
                Ok(true) => done.rewritten += 1,
                Ok(false) => {}
                Err(warning) => done.warnings.push(warning),
            }
        }
        pending_index::forget_thread(&root, thread_id);
        if let Ok(entries) = std::fs::read_dir(&thread_dir) {
            for entry in entries.flatten().filter(|e| e.path().is_dir()) {
                pending_index::note_entry(&entry.path());
            }
        }
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(user_root: &Path, thread: &str, name: &str, origin: &Path) -> PathBuf {
        let dir = user_root
            .join(CACHE)
            .join(EDITS_SUBDIR)
            .join(thread)
            .join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(ORIGIN_FILE), external_string(origin)).unwrap();
        dir
    }

    #[test]
    fn entries_move_to_the_new_hash_and_resume_after_a_half_done_rename() {
        let tmp = tempfile::tempdir().unwrap();
        let user_root = tmp.path().join("user");
        let old = tmp.path().join("old");
        let new = tmp.path().join("new");
        std::fs::create_dir_all(new.join("src")).unwrap();
        std::fs::write(new.join("src").join("a.rs"), b"x").unwrap();
        entry(
            &user_root,
            "t1",
            "stale-hash",
            &old.join("src").join("a.rs"),
        );
        let outside = entry(&user_root, "t1", "keep", &tmp.path().join("elsewhere.rs"));
        // 上次改名后中断：目录已是新哈希，旁注还是旧路径。
        let new_b = new.join("b.rs");
        let half = entry(
            &user_root,
            "t1",
            &source_dir_name(&new_b),
            &old.join("b.rs"),
        );

        let done = relocate_threads(&user_root, &["t1".into()], &old, &new);
        assert!(done.warnings.is_empty(), "{:?}", done.warnings);
        assert_eq!(done.rewritten, 2);
        let moved = user_root
            .join(CACHE)
            .join(EDITS_SUBDIR)
            .join("t1")
            .join(source_dir_name(&new.join("src").join("a.rs")));
        assert_eq!(
            raw_origin(&moved).map(PathBuf::from),
            Some(new.join("src").join("a.rs"))
        );
        assert_eq!(raw_origin(&half).map(PathBuf::from), Some(new_b));
        assert!(outside.is_dir(), "不在旧根下的条目不动");
        let again = relocate_threads(&user_root, &["t1".into()], &old, &new);
        assert_eq!(again.rewritten, 0, "幂等");
    }
}
