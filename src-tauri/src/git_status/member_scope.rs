//! 联调组成员 Git 根绑定：禁止 `rev-parse` 向上穿透到成员外层 `.git`。
//!
//! 规则：
//! - 只认 `member_root/.git`（文件或目录），不沿祖先链查找；
//! - 解析出的 `toplevel` 必须与成员根为同一目录，否则视为边界错误；
//! - 文件归属按允许根的**最长前缀**匹配，避免父成员抢占嵌套仓库。

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use super::codes;
use super::error::GitStatusError;

/// `GIT_DIR` / `GIT_WORK_TREE` 绑定，强制 git 子进程使用成员自己的仓库。
#[derive(Debug, Clone)]
pub struct MemberGitEnv {
    pub git_dir: String,
    pub work_tree: String,
}

impl MemberGitEnv {
    pub fn pairs(&self) -> [(&str, &str); 2] {
        [
            ("GIT_DIR", self.git_dir.as_str()),
            ("GIT_WORK_TREE", self.work_tree.as_str()),
        ]
    }
}

/// 只检查 `root/.git` 是否存在，不沿祖先向上走。
pub fn local_git_marker(root: &Path) -> Result<Option<PathBuf>, GitStatusError> {
    let marker = root.join(".git");
    match std::fs::symlink_metadata(&marker) {
        Ok(_) => Ok(Some(marker)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(GitStatusError::new(
            codes::REPO_ROOT_MISMATCH,
            format!(
                "cannot inspect Git metadata at {}: {error}",
                marker.display()
            ),
        )),
    }
}

/// 解析成员根上的 gitdir（普通仓库目录或 worktree 的 `gitdir:` 指针）。
pub fn resolve_git_dir(member_root: &Path) -> Result<Option<PathBuf>, GitStatusError> {
    let Some(marker) = local_git_marker(member_root)? else {
        return Ok(None);
    };
    let meta = std::fs::symlink_metadata(&marker).map_err(|error| {
        GitStatusError::new(
            codes::REPO_ROOT_MISMATCH,
            format!(
                "cannot inspect Git metadata at {}: {error}",
                marker.display()
            ),
        )
    })?;
    if meta.is_dir() {
        return Ok(Some(marker));
    }
    if meta.is_file() {
        let content = std::fs::read_to_string(&marker).map_err(|error| {
            GitStatusError::new(
                codes::REPO_ROOT_MISMATCH,
                format!(
                    "cannot read gitdir pointer at {}: {error}",
                    marker.display()
                ),
            )
        })?;
        for line in content.lines() {
            let line = line.trim();
            let Some(rest) = line.strip_prefix("gitdir:") else {
                continue;
            };
            let pointed = PathBuf::from(rest.trim());
            let git_dir = if pointed.is_absolute() {
                pointed
            } else {
                member_root.join(pointed)
            };
            return Ok(Some(git_dir));
        }
        return Err(GitStatusError::new(
            codes::REPO_ROOT_MISMATCH,
            format!(
                "Git pointer at {} is missing a gitdir: line",
                marker.display()
            ),
        ));
    }
    Ok(Some(marker))
}

fn git_path_string(path: &Path) -> String {
    let canonical = canonical_or_abs(path);
    let raw = canonical.to_string_lossy();
    raw.strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(&raw)
        .to_string()
}

/// 成员根自身有 `.git` 时构造绑定环境；没有则 `Ok(None)`。
pub fn member_git_env(member_root: &Path) -> Result<Option<MemberGitEnv>, GitStatusError> {
    let Some(git_dir) = resolve_git_dir(member_root)? else {
        return Ok(None);
    };
    Ok(Some(MemberGitEnv {
        git_dir: git_path_string(&git_dir),
        work_tree: git_path_string(member_root),
    }))
}

fn strip_verbatim(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw
        .strip_prefix(r"\\?\")
        .or_else(|| raw.strip_prefix("//?/"))
        .unwrap_or(&raw);
    let normalized = stripped
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    if cfg!(windows) {
        normalized.to_ascii_lowercase()
    } else {
        normalized
    }
}

fn canonical_or_abs(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// 两个目录是否为同一路径（canonicalize + Windows 大小写 / 分隔符归一）。
pub fn same_canonical_dir(left: &Path, right: &Path) -> bool {
    let left = canonical_or_abs(left);
    let right = canonical_or_abs(right);
    left == right || strip_verbatim(&left) == strip_verbatim(&right)
}

/// `child` 是否等于或位于 `root` 之下。
pub fn path_is_inside(child: &Path, root: &Path) -> bool {
    if same_canonical_dir(child, root) {
        return true;
    }
    let child = strip_verbatim(&canonical_or_abs(child));
    let root = strip_verbatim(&canonical_or_abs(root));
    child == root || child.starts_with(&format!("{root}/"))
}

/// 在允许根中找覆盖 `path` 的最长前缀（嵌套仓库优先于父成员）。
pub fn resolve_member_root_for_path(path: &Path, allowed_roots: &[PathBuf]) -> Option<PathBuf> {
    let mut best: Option<(usize, PathBuf)> = None;
    for root in allowed_roots {
        if !path_is_inside(path, root) {
            continue;
        }
        let canonical = canonical_or_abs(root);
        let score = strip_verbatim(&canonical).len();
        if best
            .as_ref()
            .is_none_or(|(best_score, _)| score >= *best_score)
        {
            best = Some((score, canonical));
        }
    }
    best.map(|(_, root)| root)
}

/// `rev-parse --show-toplevel` 的结果必须等于成员根。
pub fn assert_repo_bound_to_member(
    member_root: &Path,
    toplevel: &Path,
) -> Result<(), GitStatusError> {
    if same_canonical_dir(member_root, toplevel) {
        return Ok(());
    }
    Err(GitStatusError::new(
        codes::REPO_ROOT_MISMATCH,
        format!(
            "git resolved repository root {} outside member root {}",
            toplevel.display(),
            member_root.display()
        ),
    ))
}

/// 成员根 → 文件的正斜杠相对路径（供 `git show` / hunk plumbing 使用）。
pub fn relative_to_member(file: &Path, member_root: &Path) -> Option<String> {
    let file = canonical_or_abs(file);
    let member_root = canonical_or_abs(member_root);
    let file_norm = strip_verbatim(&file);
    let root_norm = strip_verbatim(&member_root);
    let relative = if file_norm == root_norm {
        return None;
    } else {
        file_norm.strip_prefix(&format!("{root_norm}/"))?
    };
    Some(relative.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn local_git_marker_does_not_walk_ancestors() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        let child = dir.path().join("nested");
        fs::create_dir(&child).unwrap();
        assert!(local_git_marker(dir.path()).unwrap().is_some());
        assert!(local_git_marker(&child).unwrap().is_none());
    }

    #[test]
    fn longest_prefix_prefers_nested_member() {
        let dir = tempdir().unwrap();
        let parent = dir.path().join("parent");
        let child = parent.join("repo");
        fs::create_dir_all(&child).unwrap();
        let file = child.join("src.rs");
        fs::write(&file, "x").unwrap();
        let allowed = vec![parent.clone(), child.clone()];
        let resolved = resolve_member_root_for_path(&file, &allowed).unwrap();
        assert!(same_canonical_dir(&resolved, &child));
    }

    #[test]
    fn assert_repo_bound_rejects_outer_toplevel() {
        let dir = tempdir().unwrap();
        let outer = dir.path().join("outer");
        let inner = outer.join("inner");
        fs::create_dir_all(&inner).unwrap();
        let err = assert_repo_bound_to_member(&inner, &outer).unwrap_err();
        assert_eq!(err.code, codes::REPO_ROOT_MISMATCH);
    }

    #[test]
    fn relative_to_member_uses_forward_slashes() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("repo");
        let file = root.join("src").join("a.ts");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "x").unwrap();
        assert_eq!(
            relative_to_member(&file, &root).as_deref(),
            Some("src/a.ts")
        );
    }
}
