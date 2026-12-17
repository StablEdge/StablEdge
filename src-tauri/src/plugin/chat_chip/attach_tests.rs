use std::path::Path;

use serde_json::json;
use sha2::{Digest, Sha256};

use super::attach::verify_chip_files;
use super::resolve_tests::{chip_manifest_json, chip_record, FILE, PLUGIN_ID, VERSION};
use crate::plugin::codes::{PLUGIN_CHAT_CHIP_RESOURCE_INVALID, PLUGIN_CHAT_CHIP_TOO_LARGE};
use crate::plugin::registry::PluginRecord;
use crate::plugin::trust::TRUST_OFFICIAL;

const BYTES: &[u8] = b"\x89PNG\r\n\x1a\nsample";

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// 写进 `root/<plugin_id>/<version>/<relative>`，并把清单 `files` 里的哈希改成真实值。
pub(crate) fn installed(root: &Path, files: &[(&str, &[u8])]) -> PluginRecord {
    let mut manifest = chip_manifest_json();
    for (relative, bytes) in files {
        let target = root.join(PLUGIN_ID).join(VERSION).join(relative);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(&target, bytes).unwrap();
        manifest["files"][*relative] = json!(sha256(bytes));
    }
    chip_record(manifest, TRUST_OFFICIAL)
}

#[test]
fn verified_files_carry_package_path_name_and_size() {
    let temp = tempfile::tempdir().unwrap();
    let record = installed(temp.path(), &[(FILE, BYTES)]);
    let files = verify_chip_files(&record, temp.path(), &[FILE.to_owned()]).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].name, "sample.png");
    assert_eq!(files[0].size, BYTES.len() as u64);
    assert!(files[0].source.ends_with("sample.png"));
    assert!(verify_chip_files(&record, temp.path(), &[])
        .unwrap()
        .is_empty());
}

#[test]
fn undeclared_missing_or_tampered_files_are_resource_invalid() {
    let temp = tempfile::tempdir().unwrap();
    let record = installed(temp.path(), &[(FILE, BYTES)]);
    for path in [
        "payload/resources/chips/other.png",
        "payload/../plugin.json",
    ] {
        let error = verify_chip_files(&record, temp.path(), &[path.to_owned()]).unwrap_err();
        assert_eq!(error.code, PLUGIN_CHAT_CHIP_RESOURCE_INVALID, "{path}");
    }
    let target = temp.path().join(PLUGIN_ID).join(VERSION).join(FILE);
    std::fs::write(&target, b"tampered").unwrap();
    let error = verify_chip_files(&record, temp.path(), &[FILE.to_owned()]).unwrap_err();
    assert_eq!(error.code, PLUGIN_CHAT_CHIP_RESOURCE_INVALID);
    std::fs::remove_file(&target).unwrap();
    let error = verify_chip_files(&record, temp.path(), &[FILE.to_owned()]).unwrap_err();
    assert_eq!(error.code, PLUGIN_CHAT_CHIP_RESOURCE_INVALID);
}

#[test]
fn oversized_file_is_too_large() {
    let temp = tempfile::tempdir().unwrap();
    let record = installed(temp.path(), &[(FILE, BYTES)]);
    let target = temp.path().join(PLUGIN_ID).join(VERSION).join(FILE);
    let file = std::fs::File::create(&target).unwrap();
    // 稀疏扩展到 32MB + 1：只看 metadata 长度就拒绝，不读内容。
    file.set_len(crate::plugin::manifest::CHAT_CHIP_FILE_MAX_BYTES + 1)
        .unwrap();
    let error = verify_chip_files(&record, temp.path(), &[FILE.to_owned()]).unwrap_err();
    assert_eq!(error.code, PLUGIN_CHAT_CHIP_TOO_LARGE);
}
