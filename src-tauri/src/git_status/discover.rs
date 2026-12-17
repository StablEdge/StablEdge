//! 项目目录内的子仓库发现：一个项目文件夹下可能并列放着多个独立 Git 仓库。
//!
//! 只向下扫描有限深度，跳过隐藏目录、依赖与构建产物目录，不跟随符号链接；
//! 结果按根目录短时缓存——每次 git 命令都要取允许边界，不能每次都遍历磁盘。

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use super::constants;

/// 根目录 → (扫描时刻, 发现的子仓库根)。
type DiscoverCache = Mutex<HashMap<PathBuf, (Instant, Vec<PathBuf>)>>;

fn cache() -> &'static DiscoverCache {
    static CACHE: OnceLock<DiscoverCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || constants::DISCOVER_SKIP_DIRS.contains(&name)
}

fn scan(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut visited = 0usize;
    let mut queue = VecDeque::from([(root.to_path_buf(), 0usize)]);
    while let Some((dir, depth)) = queue.pop_front() {
        if depth >= constants::DISCOVER_MAX_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !kind.is_dir() || kind.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            if skipped(&name.to_string_lossy()) {
                continue;
            }
            visited += 1;
            if visited > constants::DISCOVER_MAX_DIRS {
                return found;
            }
            let path = entry.path();
            if path.join(".git").exists() {
                found.push(path.clone());
                if found.len() >= constants::DISCOVER_MAX_REPOS {
                    return found;
                }
            }
            queue.push_back((path, depth + 1));
        }
    }
    found
}

/// `root` 之下（不含 `root` 自身）带 `.git` 的目录，按发现顺序（浅层在前）。
pub fn nested_repo_roots(root: &Path) -> Vec<PathBuf> {
    let now = Instant::now();
    if let Ok(cache) = cache().lock() {
        if let Some((at, roots)) = cache.get(root) {
            if now.duration_since(*at) < constants::DISCOVER_CACHE_TTL {
                return roots.clone();
            }
        }
    }
    let roots = scan(root);
    if let Ok(mut cache) = cache().lock() {
        cache.retain(|_, (at, _)| now.duration_since(*at) < constants::DISCOVER_CACHE_TTL);
        cache.insert(root.to_path_buf(), (now, roots.clone()));
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn finds_sibling_and_nested_repositories() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("frontend/.git")).unwrap();
        fs::create_dir_all(root.join("services/api/.git")).unwrap();
        fs::create_dir_all(root.join("frontend/libs/ui/.git")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();

        let mut found = scan(root);
        found.sort();
        assert_eq!(
            found,
            vec![
                root.join("frontend"),
                root.join("frontend/libs/ui"),
                root.join("services/api"),
            ]
        );
    }

    #[test]
    fn skips_dependency_and_hidden_directories() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("node_modules/pkg/.git")).unwrap();
        fs::create_dir_all(root.join(".cache/repo/.git")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        assert!(scan(root).is_empty());
    }

    #[test]
    fn stops_at_the_depth_limit() {
        let dir = tempdir().unwrap();
        let mut deep = dir.path().to_path_buf();
        for level in 0..=constants::DISCOVER_MAX_DEPTH {
            deep = deep.join(format!("d{level}"));
        }
        fs::create_dir_all(deep.join(".git")).unwrap();
        assert!(scan(dir.path()).is_empty());
    }
}
