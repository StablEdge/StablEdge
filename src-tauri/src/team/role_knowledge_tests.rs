use super::codes::*;
use super::constants::{KNOWLEDGE_DIR, KNOWLEDGE_FILE_MAX_BYTES, KNOWLEDGE_INDEX_FILE};
use super::role_knowledge::*;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

fn source(dir: &Path, name: &str, body: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, body).unwrap();
    path
}

#[test]
fn role_id_and_file_name_must_be_plain() {
    let root = tempdir().unwrap();
    assert!(role_dir(root.path(), "r-coder_1").is_ok());
    for bad in ["", "../x", "a/b", "a\\b", "角色"] {
        assert_eq!(
            role_dir(root.path(), bad).unwrap_err().code,
            TEAM_INVALID_INPUT
        );
    }
    for bad in ["../x.md", "a/b.md", ".hidden", "C:x"] {
        let err = delete_file(root.path(), "r", bad).unwrap_err();
        assert_eq!(err.code, TEAM_INVALID_INPUT, "{bad}");
    }
}

#[test]
fn import_lists_and_replaces_same_name() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let a = source(outside.path(), "规范.md", b"v1");
    let b = source(outside.path(), "b.pdf", b"pdf-bytes");
    import_files(root.path(), "r", &[a.clone(), b]).unwrap();
    std::fs::write(&a, b"version two").unwrap();
    import_files(root.path(), "r", &[a]).unwrap();

    let listing = list_files(root.path(), "r").unwrap();
    let names: Vec<&str> = listing.files.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["b.pdf", "规范.md"]);
    assert_eq!(listing.files[1].size, 11);
    assert_eq!(listing.total_bytes, 20);
    assert!(listing.files.iter().all(|f| f.readable.is_none()));
    assert!(list_files(root.path(), "other").unwrap().files.is_empty());
}

#[test]
fn readable_comes_from_index_only_while_size_matches() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let scan = source(outside.path(), "scan.pdf", b"1234");
    let doc = source(outside.path(), "doc.md", b"12");
    import_files(root.path(), "r", &[scan, doc]).unwrap();
    let index = r#"{"files":{"scan.pdf":{"size":4,"readable":false},"doc.md":{"size":99,"readable":true}}}"#;
    std::fs::write(
        role_dir(root.path(), "r")
            .unwrap()
            .join(KNOWLEDGE_INDEX_FILE),
        index,
    )
    .unwrap();
    let listing = list_files(root.path(), "r").unwrap();
    let readable: Vec<Option<bool>> = listing.files.iter().map(|f| f.readable).collect();
    assert_eq!(readable, [None, Some(false)]);
}

#[test]
fn import_checks_limits_before_copying() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let ok = source(outside.path(), "ok.txt", b"x");
    let big = outside.path().join("big.bin");
    let file = std::fs::File::create(&big).unwrap();
    file.set_len(KNOWLEDGE_FILE_MAX_BYTES + 1).unwrap();
    let err = import_files(root.path(), "r", &[ok.clone(), big]).unwrap_err();
    assert_eq!(err.code, TEAM_KNOWLEDGE_TOO_LARGE);
    let err = import_files(root.path(), "r", &[outside.path().to_path_buf()]).unwrap_err();
    assert_eq!(err.code, TEAM_INVALID_INPUT);
    assert!(list_files(root.path(), "r").unwrap().files.is_empty());
}

#[test]
fn delete_file_and_role_data() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    import_files(root.path(), "r", &[source(outside.path(), "a.md", b"a")]).unwrap();
    std::fs::write(
        role_dir(root.path(), "r")
            .unwrap()
            .join(KNOWLEDGE_DIR)
            .join(".a.md.partial"),
        b"leftover",
    )
    .unwrap();
    assert_eq!(list_files(root.path(), "r").unwrap().files.len(), 1);
    assert_eq!(
        delete_file(root.path(), "r", "missing.md")
            .unwrap_err()
            .code,
        TEAM_KNOWLEDGE_NOT_FOUND
    );
    delete_file(root.path(), "r", "a.md").unwrap();
    assert!(list_files(root.path(), "r").unwrap().files.is_empty());
    remove_role_data(root.path(), "r").unwrap();
    assert!(!role_dir(root.path(), "r").unwrap().exists());
    remove_role_data(root.path(), "never").unwrap();
}
