//! `write_file_bytes` 原子写：替换后内容正确、临时文件不残留，及各退回原地写的场景。

use super::*;

fn setup() -> (tempfile::TempDir, FileSecurityGuard, PathBuf) {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path().to_path_buf();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(&user_root, &kb, &conv);
    (tmp, guard, kb)
}

fn leftover_temp_files(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(ATOMIC_WRITE_TEMP_PREFIX))
        .collect()
}

#[tokio::test]
async fn atomic_write_replaces_content_without_leftovers() {
    let (_tmp, guard, kb) = setup();
    let target = kb.join("page.html");
    std::fs::write(&target, b"<old>\r\n").unwrap();
    guard
        .write_file_bytes(target.to_str().unwrap(), b"<new>\r\n", None)
        .await
        .expect("replace existing file");
    assert_eq!(std::fs::read(&target).unwrap(), b"<new>\r\n");
    assert!(leftover_temp_files(&kb).is_empty());
}

#[tokio::test]
async fn atomic_write_creates_missing_file() {
    let (_tmp, guard, kb) = setup();
    let target = kb.join("nested").join("new.txt");
    guard
        .write_file_bytes(target.to_str().unwrap(), b"fresh", None)
        .await
        .expect("create new file");
    assert_eq!(std::fs::read(&target).unwrap(), b"fresh");
    assert!(leftover_temp_files(target.parent().unwrap()).is_empty());
}

#[tokio::test]
async fn hard_linked_file_is_written_in_place() {
    let (_tmp, guard, kb) = setup();
    let target = kb.join("linked.txt");
    let other = kb.join("other-name.txt");
    std::fs::write(&target, b"old").unwrap();
    std::fs::hard_link(&target, &other).unwrap();
    guard
        .write_file_bytes(target.to_str().unwrap(), b"shared", None)
        .await
        .expect("write hard-linked file");
    // 原地写才能让另一个链接看到新内容；替换会断开链接。
    assert_eq!(std::fs::read(&other).unwrap(), b"shared");
    assert!(leftover_temp_files(&kb).is_empty());
}

#[tokio::test]
async fn read_only_file_keeps_error_and_leaves_no_temp() {
    let (_tmp, guard, kb) = setup();
    let target = kb.join("locked.txt");
    std::fs::write(&target, b"keep").unwrap();
    let mut permissions = std::fs::metadata(&target).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&target, permissions.clone()).unwrap();

    let error = guard
        .write_file_bytes(target.to_str().unwrap(), b"changed", None)
        .await
        .expect_err("read-only file must not be overwritten");
    assert!(matches!(error, SecurityError::Io(_)));
    assert_eq!(std::fs::read(&target).unwrap(), b"keep");
    assert!(std::fs::metadata(&target).unwrap().permissions().readonly());
    assert!(leftover_temp_files(&kb).is_empty());

    // 清理只读属性，便于临时目录删除。
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    std::fs::set_permissions(&target, permissions).unwrap();
}
