//! 「转为 PNG / JPG」：写到原图同目录，不弹保存对话框。
//!
//! 重名按 `名 (n).ext` 递增（与文件树粘贴的 `unique_dest` 同一种命名）；用 `create_new` 打开，
//! 检查与写入之间别人抢先建了同名文件也不会被覆盖。目标照旧过 [`check_dest`]：不写进应用数据 /
//! 安装目录、不等于原图。

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use tokio::io::AsyncWriteExt;

use crate::commands::error::{CommandResult, SerializableError};

use super::codes::{MEDIA_OP_FAILED, MEDIA_SAVE_DEST_DENIED, MEDIA_SIBLING_MAX_SUFFIX};
use super::paths::check_dest;

fn err(op: &str, code: &str, detail: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(code, format!("{op}: {detail}"))
}

/// 第 `n` 个候选名：0 为原名，之后是 `名 (n).ext`；没有扩展名（或 `.env` 这类）时整体当名字。
pub fn candidate_name(file_name: &str, n: u32) -> String {
    if n == 0 {
        return file_name.to_string();
    }
    match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{stem} ({n}).{ext}"),
        _ => format!("{file_name} ({n})"),
    }
}

/// 文件名只能是单独一段（不含分隔符、不是 `.` / `..`），防止借文件名写到别的目录。
fn ensure_plain_file_name(op: &str, file_name: &str) -> CommandResult<()> {
    let path = Path::new(file_name);
    let single = path
        .file_name()
        .is_some_and(|name| name == path.as_os_str());
    if single && !file_name.contains(['/', '\\']) {
        Ok(())
    } else {
        Err(err(op, MEDIA_SAVE_DEST_DENIED, "文件名不能包含路径"))
    }
}

/// 新建并写入；目标已存在时返回 `Ok(false)`，交给调用方换下一个名字。
async fn create_and_write(op: &str, target: &Path, bytes: &[u8]) -> CommandResult<bool> {
    let opened = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .await;
    let mut file = match opened {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(false),
        Err(e) => return Err(err(op, MEDIA_OP_FAILED, format!("create: {e}"))),
    };
    let written = match file.write_all(bytes).await {
        Ok(()) => file.flush().await,
        Err(e) => Err(e),
    };
    if let Err(e) = written {
        drop(file);
        // 写了一半的文件留着只会误导用户，尽力删掉；删不掉也以写入失败为准。
        let _ = tokio::fs::remove_file(target).await;
        return Err(err(op, MEDIA_OP_FAILED, format!("write: {e}")));
    }
    Ok(true)
}

/// 把 `bytes` 写到 `source` 所在目录下的 `file_name`（重名加序号），返回实际写入的路径。
pub async fn write_beside(
    op: &str,
    source: &Path,
    file_name: &str,
    bytes: &[u8],
    protected_roots: &[PathBuf],
) -> CommandResult<PathBuf> {
    ensure_plain_file_name(op, file_name)?;
    let dir = source
        .parent()
        .ok_or_else(|| err(op, MEDIA_SAVE_DEST_DENIED, "原图没有所在文件夹"))?;
    for n in 0..=MEDIA_SIBLING_MAX_SUFFIX {
        let candidate = dir.join(candidate_name(file_name, n));
        if candidate.exists() {
            continue;
        }
        let target = check_dest(op, &candidate, Some(source), protected_roots)?;
        if create_and_write(op, &target, bytes).await? {
            return Ok(target);
        }
    }
    Err(err(op, MEDIA_OP_FAILED, "同名文件太多"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const OP: &str = "t";

    #[test]
    fn candidate_names_count_up_before_the_extension() {
        assert_eq!(candidate_name("a.png", 0), "a.png");
        assert_eq!(candidate_name("a.png", 2), "a (2).png");
        assert_eq!(candidate_name("a.b.jpg", 1), "a.b (1).jpg");
        assert_eq!(candidate_name("noext", 1), "noext (1)");
        assert_eq!(candidate_name(".env", 1), ".env (1)");
    }

    #[tokio::test]
    async fn writes_next_to_source_and_numbers_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("pic.webp");
        std::fs::write(&src, b"orig").unwrap();
        let first = write_beside(OP, &src, "pic.png", b"one", &[])
            .await
            .unwrap();
        assert!(first.ends_with("pic.png"));
        let second = write_beside(OP, &src, "pic.png", b"two", &[])
            .await
            .unwrap();
        assert!(second.ends_with("pic (1).png"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read(&second).unwrap(), b"two");
        assert_eq!(std::fs::read(&src).unwrap(), b"orig");
    }

    #[tokio::test]
    async fn never_overwrites_the_source_itself() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("pic.png");
        std::fs::write(&src, b"orig").unwrap();
        let written = write_beside(OP, &src, "pic.png", b"new", &[])
            .await
            .unwrap();
        assert!(written.ends_with("pic (1).png"));
        assert_eq!(std::fs::read(&src).unwrap(), b"orig");
    }

    #[tokio::test]
    async fn rejects_path_like_names_and_protected_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("pic.webp");
        std::fs::write(&src, b"orig").unwrap();
        for bad in ["../x.png", "sub/x.png", "sub\\x.png", "..", ""] {
            let e = write_beside(OP, &src, bad, b"x", &[]).await.unwrap_err();
            assert_eq!(e.code, MEDIA_SAVE_DEST_DENIED, "{bad}");
        }
        let protected = vec![dir.path().to_path_buf()];
        let e = write_beside(OP, &src, "pic.png", b"x", &protected)
            .await
            .unwrap_err();
        assert_eq!(e.code, MEDIA_SAVE_DEST_DENIED);
        assert!(!dir.path().join("pic.png").exists());
    }
}
