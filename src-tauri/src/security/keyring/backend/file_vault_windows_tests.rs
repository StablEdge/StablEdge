//! 文件凭据后端（Windows）：布局与转义、读写删、删完删空目录、原子写、建时即私有、读前核对、
//! 卸载整删。照 C1 `ef882fe58` 改写（权限断言换成 ACL，只用临时目录；属主不对、符号链接两支要
//! 管理员才造得出来，不测）。Linux 同名用例在 `file_vault_tests.rs`，断言各按平台，合并时分开放。

use std::path::{Path, PathBuf};

use keyring::credential::CredentialBuilderApi;

use super::file_atomic::{temp_path_for, write_atomically};
use super::file_credential::FileCredentialBuilder;
use super::file_perms::INSECURE_CODE;
use super::file_vault::{
    entry_file_name, escape_service, remove_all, Vault, MAX_STEM_BYTES, VAULT_VERSION,
};
use super::{credential_backend, CredentialBackend, CREDENTIALS_DIR_NAME};
use crate::security::private_acl::{check, open_private_file};

const SERVICE: &str = "stabedge-test";

fn entry(root: &Path, service: &str, user: &str) -> keyring::Entry {
    let builder = FileCredentialBuilder::new(root.to_path_buf());
    keyring::Entry::new_with_credential(builder.build(None, service, user).expect("build"))
}

fn credentials_dir(temp: &tempfile::TempDir) -> PathBuf {
    temp.path().join(CREDENTIALS_DIR_NAME)
}

fn entry_path(root: &Path, service: &str, key: &str) -> PathBuf {
    root.join(escape_service(service))
        .join(entry_file_name(key))
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|items| {
            items
                .filter_map(Result::ok)
                .map(|item| item.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn assert_insecure(result: keyring::Result<String>) {
    match result {
        Err(keyring::Error::NoStorageAccess(error)) => {
            assert!(error.to_string().contains(INSECURE_CODE), "{error}");
        }
        other => panic!("expected an insecure-file refusal, got {other:?}"),
    }
}

/// 换成按默认权限新建的文件（继承目录的 ACE、DACL 不受保护），内容照旧。
fn replace_with_inherited_acl(path: &Path) {
    let body = std::fs::read(path).unwrap();
    std::fs::remove_file(path).unwrap();
    std::fs::write(path, body).unwrap();
}

#[test]
fn unit_test_process_never_switches_to_files() {
    assert_eq!(credential_backend(), CredentialBackend::System);
}

#[test]
fn names_escape_service_and_hash_the_key() {
    assert_eq!(escape_service("stabedge-e2e_1"), "stabedge-e2e_1");
    assert_eq!(escape_service(".."), "%2E%2E");
    assert_eq!(escape_service("a/b\\c:d"), "a%2Fb%5Cc%3Ad");
    for hostile in ["..", ".", "..\\..\\Windows", "C:\\abs", "a\0b", "x:stream"] {
        let stem = escape_service(hostile);
        assert!(
            !stem.contains(['/', '\\', '.', ':', '\0']),
            "{hostile:?} -> {stem}"
        );
    }
    let name = entry_file_name("..\\..\\x");
    assert_eq!(name.len(), 64 + ".json".len());
    assert!(name.ends_with(".json") && !name[..64].contains(['/', '\\', '.']));
    assert_ne!(entry_file_name("a"), entry_file_name("b"));
}

#[test]
fn hostile_names_stay_inside_the_credentials_dir() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, "..\\..\\outside", "..\\..\\x")
        .set_password("v")
        .unwrap();
    assert_eq!(names(temp.path()), vec![CREDENTIALS_DIR_NAME.to_owned()]);
    assert_eq!(names(&root), vec!["%2E%2E%5C%2E%2E%5Coutside".to_owned()]);
    assert!(entry_path(&root, "..\\..\\outside", "..\\..\\x").is_file());
}

#[test]
fn empty_or_oversized_names_are_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    assert!(matches!(
        Vault::open(&root, ""),
        Err(keyring::Error::Invalid(..))
    ));
    let long = "x".repeat(MAX_STEM_BYTES + 1);
    assert!(matches!(
        Vault::open(&root, &long),
        Err(keyring::Error::TooLong(..))
    ));
    let builder = FileCredentialBuilder::new(root.clone());
    assert!(matches!(
        builder.build(None, SERVICE, ""),
        Err(keyring::Error::Invalid(..))
    ));
    assert!(!root.exists(), "rejected names never create files");
}

#[test]
fn round_trip_through_keyring_entry() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    let session = entry(&root, SERVICE, "tenant:hash:session");
    assert!(matches!(
        session.get_password(),
        Err(keyring::Error::NoEntry)
    ));
    session.set_password("{\"accessToken\":\"AT\"}").unwrap();
    assert_eq!(session.get_password().unwrap(), "{\"accessToken\":\"AT\"}");
    session.set_password("rotated").unwrap();
    assert_eq!(session.get_password().unwrap(), "rotated");
    let bytes = entry(&root, SERVICE, "binary");
    bytes.set_secret(&[0, 159, 255]).unwrap();
    assert_eq!(bytes.get_secret().unwrap(), vec![0, 159, 255]);
    assert_eq!(names(&root.join(SERVICE)).len(), 2, "one file per entry");
}

#[test]
fn delete_removes_the_entry_file_then_empty_dirs() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    let session = entry(&root, SERVICE, "session");
    let mobile = entry(&root, SERVICE, "mobile");
    session.set_password("s").unwrap();
    mobile.set_password("m").unwrap();
    session.delete_credential().unwrap();
    assert!(
        !entry_path(&root, SERVICE, "session").exists(),
        "logout deletes the file"
    );
    assert!(matches!(
        session.get_password(),
        Err(keyring::Error::NoEntry)
    ));
    assert!(matches!(
        session.delete_credential(),
        Err(keyring::Error::NoEntry)
    ));
    assert_eq!(mobile.get_password().unwrap(), "m");
    mobile.delete_credential().unwrap();
    assert!(
        !root.exists(),
        "the last delete removes the empty directories"
    );
}

#[test]
fn file_layout_is_versioned_and_named_after_its_entry() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("secret").unwrap();
    let body = std::fs::read_to_string(entry_path(&root, SERVICE, "k")).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(parsed["version"], VAULT_VERSION);
    assert_eq!(parsed["service"], SERVICE);
    assert_eq!(parsed["key"], "k");
    assert_eq!(parsed["secret"], "c2VjcmV0");
}

/// 坏内容用私有描述符写进去（`write_atomically`），只测「内容坏」这一条，不和权限核对混在一起。
#[test]
fn corrupt_or_unknown_files_are_errors_without_their_content() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("v").unwrap();
    let path = entry_path(&root, SERVICE, "k");
    for body in [
        "{\"version\":1,\"service\":\"SECRET-SHAPED\"".to_owned(),
        format!(
            "{{\"version\":{},\"service\":\"s\",\"key\":\"k\",\"secret\":\"\"}}",
            VAULT_VERSION + 1
        ),
        format!(
            "{{\"version\":{VAULT_VERSION},\"service\":\"other\",\"key\":\"k\",\"secret\":\"\"}}"
        ),
    ] {
        write_atomically(&path, body.as_bytes()).unwrap();
        match entry(&root, SERVICE, "k").get_password() {
            Err(keyring::Error::PlatformFailure(error)) => {
                assert!(!error.to_string().contains("SECRET-SHAPED"), "{error}");
            }
            other => panic!("expected a failure, got {other:?}"),
        }
        assert_eq!(
            std::fs::read(&path).unwrap(),
            body.as_bytes(),
            "not overwritten"
        );
    }
}

#[test]
fn new_dirs_and_files_are_private_from_creation() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("v").unwrap();
    check::verify_dir(&root).expect("root is private");
    check::verify_dir(&root.join(SERVICE)).expect("service dir is private");
    open_private_file(&entry_path(&root, SERVICE, "k")).expect("entry is private");
}

#[test]
fn inherited_acl_file_is_refused_and_left_as_is() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("v").unwrap();
    let path = entry_path(&root, SERVICE, "k");
    replace_with_inherited_acl(&path);
    assert_insecure(entry(&root, SERVICE, "k").get_password());
    assert!(entry(&root, SERVICE, "k").set_password("w").is_err());
    assert!(
        open_private_file(&path).is_err(),
        "never repaired or replaced"
    );
}

#[test]
fn default_acl_dirs_are_refused_for_reads_and_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    std::fs::create_dir(&root).unwrap();
    assert_insecure(entry(&root, SERVICE, "k").get_password());
    assert!(entry(&root, SERVICE, "k").set_password("w").is_err());
    assert!(
        check::verify_dir(&root).is_err(),
        "never repaired automatically"
    );
    assert_eq!(names(&root), Vec::<String>::new(), "nothing written");
}

#[test]
fn a_file_where_a_dir_belongs_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    std::fs::write(&root, b"not a dir").unwrap();
    assert_insecure(entry(&root, SERVICE, "k").get_password());
}

#[test]
fn atomic_write_replaces_and_leaves_no_temp_files() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("entry.json");
    write_atomically(&path, b"one").unwrap();
    write_atomically(&path, b"two").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"two");
    open_private_file(&path).expect("replacement keeps the private descriptor");
    assert_eq!(names(temp.path()), vec!["entry.json".to_owned()]);
    let first = temp_path_for(&path);
    assert_eq!(first.parent(), path.parent());
    let name = first.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        name.starts_with(".entry.json.") && name.ends_with(".tmp"),
        "{name}"
    );
    assert_ne!(
        temp_path_for(&path),
        first,
        "each write gets its own temp name"
    );
}

#[test]
fn failed_write_removes_its_temp_file() {
    let temp = tempfile::tempdir().unwrap();
    let target = temp.path().join("is-a-dir");
    std::fs::create_dir(&target).unwrap();
    std::fs::write(target.join("keep"), b"x").unwrap();
    assert!(write_atomically(&target, b"body").is_err());
    assert_eq!(names(temp.path()), vec!["is-a-dir".to_owned()]);
}

/// 进程死在写临时文件和改名之间留下的凭据副本：下次写或删同一个条目时清掉，别的条目的不动。
#[test]
fn leftover_temp_files_go_on_the_next_write_or_delete() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("v").unwrap();
    let dir = root.join(escape_service(SERVICE));
    let leftover = |key: &str| dir.join(format!(".{}.4242.0.tmp", entry_file_name(key)));
    for key in ["k", "other"] {
        std::fs::write(leftover(key), b"secret").unwrap();
    }
    entry(&root, SERVICE, "k").set_password("w").unwrap();
    assert!(!leftover("k").exists());
    assert!(leftover("other").exists(), "other entries untouched");
    std::fs::write(leftover("k"), b"secret").unwrap();
    entry(&root, SERVICE, "k").delete_credential().unwrap();
    assert!(!leftover("k").exists());
    assert!(leftover("other").exists());
}

#[test]
fn uninstall_removes_the_whole_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = credentials_dir(&temp);
    entry(&root, SERVICE, "k").set_password("v").unwrap();
    remove_all(&root).unwrap();
    assert!(!root.exists());
    remove_all(&root).expect("absent is fine");
}
