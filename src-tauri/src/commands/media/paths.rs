//! 另存目标路径的校验：不覆盖源文件、不是目录、父目录存在、不落进应用自身目录。
//!
//! 目标是用户在系统保存对话框里亲手选的，与 `agent_output_save_as` 一致不过文件网关的
//! 可写范围（Restricted 档下桌面、下载目录都会被拒，另存就没法用了）；作为补偿，
//! 应用数据根、当前账号数据根和安装目录一律拒绝，防止误覆盖 `user.db` 与配置。

use std::path::{Path, PathBuf};

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::path_norm::{external_string, norm};

use super::codes::{MEDIA_SAVE_DEST_DENIED, MEDIA_SAVE_SAME_PATH};

/// 另存时不许落进去的应用自身目录：安装目录、应用数据根、当前账号数据根。
pub fn app_protected_roots(user_root: &Path) -> Vec<PathBuf> {
    let mut roots = vec![user_root.to_path_buf()];
    // 与 `security::product_scope` 的软保护根同源（e2e 覆盖时含正式数据根）。
    roots.extend(crate::storage::data_root::current().protected_app_data_roots());
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        roots.push(exe_dir);
    }
    roots
}

/// 比较用的键：canonicalize 后去掉 `\\?\` 前缀并转小写（Windows 路径大小写不敏感）。
fn compare_key(path: &Path) -> PathBuf {
    PathBuf::from(external_string(&norm(path)).to_lowercase())
}

fn denied(op: &str, code: &str, detail: &str) -> SerializableError {
    SerializableError::new(code, format!("{op}: {detail}"))
}

/// 目标路径的规范形式：父目录 canonicalize 后拼回文件名（目标文件通常还不存在）。
fn resolve_dest(op: &str, dest: &Path) -> CommandResult<PathBuf> {
    if !dest.is_absolute() {
        return Err(denied(op, MEDIA_SAVE_DEST_DENIED, "目标路径必须是绝对路径"));
    }
    if dest.is_dir() {
        return Err(denied(op, MEDIA_SAVE_DEST_DENIED, "目标是一个文件夹"));
    }
    let (Some(parent), Some(name)) = (dest.parent(), dest.file_name()) else {
        return Err(denied(op, MEDIA_SAVE_DEST_DENIED, "目标路径缺少文件名"));
    };
    if !parent.is_dir() {
        return Err(denied(op, MEDIA_SAVE_DEST_DENIED, "目标所在文件夹不存在"));
    }
    Ok(norm(parent).join(name))
}

/// 校验另存目标；通过时返回规范化后的目标路径。
///
/// `source` 为源文件（有时）：规范化后大小写不敏感地比较，相同即拒绝。
pub fn check_dest(
    op: &str,
    dest: &Path,
    source: Option<&Path>,
    protected_roots: &[PathBuf],
) -> CommandResult<PathBuf> {
    let resolved = resolve_dest(op, dest)?;
    let key = compare_key(&resolved);
    if source.is_some_and(|src| compare_key(src) == key) {
        return Err(denied(
            op,
            MEDIA_SAVE_SAME_PATH,
            "不能覆盖原文件，请换一个文件名",
        ));
    }
    if protected_roots
        .iter()
        .any(|root| key.starts_with(compare_key(root)))
    {
        return Err(denied(
            op,
            MEDIA_SAVE_DEST_DENIED,
            "不能保存到应用自身的数据或安装目录",
        ));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_same_path_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.png");
        std::fs::write(&src, b"x").unwrap();
        // macOS / Linux 的文件系统可能大小写敏感，A.PNG 是另一个文件；只在 Windows 断言。
        if cfg!(windows) {
            let upper = dir.path().join("A.PNG");
            let err = check_dest("t", &upper, Some(&src), &[]).unwrap_err();
            assert_eq!(err.code, MEDIA_SAVE_SAME_PATH);
        }
        let err = check_dest("t", &src, Some(&src), &[]).unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_SAME_PATH);
    }

    #[test]
    fn rejects_directory_and_missing_parent() {
        let dir = tempfile::tempdir().unwrap();
        let err = check_dest("t", dir.path(), None, &[]).unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_DEST_DENIED);
        let missing = dir.path().join("nope").join("a.png");
        let err = check_dest("t", &missing, None, &[]).unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_DEST_DENIED);
    }

    #[test]
    fn rejects_dest_inside_protected_roots() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path().join("AppData");
        std::fs::create_dir_all(app_data.join("users")).unwrap();
        let roots = vec![app_data.clone()];
        let inside = app_data.join("users").join("user.db");
        let err = check_dest("t", &inside, None, &roots).unwrap_err();
        assert_eq!(err.code, MEDIA_SAVE_DEST_DENIED);
        let outside = dir.path().join("copy.png");
        assert!(check_dest("t", &outside, None, &roots).is_ok());
    }

    #[test]
    fn sibling_with_common_prefix_is_not_protected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("StablEdge");
        let sibling = dir.path().join("StablEdge-exports");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(check_dest("t", &sibling.join("a.png"), None, &[root]).is_ok());
    }

    #[test]
    fn protected_roots_include_user_root() {
        let dir = tempfile::tempdir().unwrap();
        assert!(app_protected_roots(dir.path()).contains(&dir.path().to_path_buf()));
    }
}
