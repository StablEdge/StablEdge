//! `git_status` 域的路径安全校验。
//!
//! 对应 `docs/工程化强制性要求.md` 的 SEC1：受控能力（git 子进程的工作目录 /
//! 被读取的文件）必须经宿主边界约束。前端传入的路径（工作区根或文件）**不可
//! 信**——必须：
//!
//! 1. canonicalize（解析符号链接 / `..`，并要求路径真实存在）；
//! 2. 落在调用方下发的某个允许根（活动工作区 / projects_home）之内。
//!
//! 本模块不感知 `AppState`，允许根由命令层注入，从而可纯函数式单测。

use std::path::{Path, PathBuf};

use super::codes;
use super::error::GitStatusError;

/// 校验并归一化 `requested`（工作区根或文件路径）：成功返回 canonical 后的绝对路径。
///
/// - `requested`：前端传入的路径（可能含 `..` / 符号链接 / 不存在）。
/// - `allowed_roots`：宿主下发的允许边界；`requested` 必须等于或位于其中之一
///   之下。空列表视为"无允许边界"，一律拒绝。
pub fn resolve_allowed_path(
    requested: &Path,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, GitStatusError> {
    let canonical = requested.canonicalize().map_err(|e| {
        GitStatusError::new(
            codes::INVALID_ROOT,
            format!("无法解析路径 (长度 {}): {e}", requested.as_os_str().len()),
        )
    })?;

    for allowed in allowed_roots {
        // 允许根本身可能不存在（如尚未创建的 projects_home）：canonicalize 失败
        // 时退回原值比较，避免因边界目录缺失而误拒所有请求。
        let allowed_canonical = allowed.canonicalize().unwrap_or_else(|_| allowed.clone());
        if canonical == allowed_canonical || canonical.starts_with(&allowed_canonical) {
            return Ok(canonical);
        }
    }

    Err(GitStatusError::new(
        codes::PATH_NOT_ALLOWED,
        "请求的目录不在允许的工作区范围内".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn accepts_root_equal_to_allowed() {
        let dir = tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let resolved = resolve_allowed_path(&root, std::slice::from_ref(&root)).unwrap();
        assert_eq!(resolved, root.canonicalize().unwrap());
    }

    #[test]
    fn accepts_root_inside_allowed() {
        let dir = tempdir().unwrap();
        let sub = dir.path().join("proj");
        fs::create_dir(&sub).unwrap();
        let resolved = resolve_allowed_path(&sub, &[dir.path().to_path_buf()]).unwrap();
        assert_eq!(resolved, sub.canonicalize().unwrap());
    }

    #[test]
    fn rejects_root_outside_allowed() {
        let allowed = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let err = resolve_allowed_path(outside.path(), &[allowed.path().to_path_buf()])
            .expect_err("外部路径必须被拒绝");
        assert_eq!(err.code, codes::PATH_NOT_ALLOWED);
    }

    #[test]
    fn rejects_nonexistent_root() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("does_not_exist");
        let err = resolve_allowed_path(&missing, &[dir.path().to_path_buf()])
            .expect_err("不存在的路径必须被拒绝");
        assert_eq!(err.code, codes::INVALID_ROOT);
    }

    #[test]
    fn rejects_when_no_allowed_roots() {
        let dir = tempdir().unwrap();
        let err = resolve_allowed_path(dir.path(), &[]).expect_err("空允许列表必须拒绝");
        assert_eq!(err.code, codes::PATH_NOT_ALLOWED);
    }

    /// `..` 逃逸到允许根之外必须被 canonicalize 后拒绝。
    #[test]
    fn rejects_dotdot_escape() {
        let base = tempdir().unwrap();
        let allowed = base.path().join("allowed");
        let sibling = base.path().join("sibling");
        fs::create_dir(&allowed).unwrap();
        fs::create_dir(&sibling).unwrap();
        // allowed/../sibling → 实际指向 sibling，不在 allowed 之下。
        let escaped = allowed.join("..").join("sibling");
        let err = resolve_allowed_path(&escaped, std::slice::from_ref(&allowed))
            .expect_err("../ 逃逸必须被拒绝");
        assert_eq!(err.code, codes::PATH_NOT_ALLOWED);
    }
}
