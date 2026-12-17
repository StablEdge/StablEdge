//! 打开前的包文件核对：完好放行；入口缺失、被改、未登记，其余界面文件缺失，路径不安全，
//! 各报对应原因；`payload/ui/` 以外的文件不在这里核。

use sha2::{Digest, Sha256};

use super::*;

const ENTRY: &str = "payload/ui/index.html";
const SCRIPT: &str = "payload/ui/assets/app.js";
const WORKER: &str = "payload/worker/main.js";
const ENTRY_BYTES: &[u8] = b"<!doctype html><title>ok</title>";
const SCRIPT_BYTES: &[u8] = b"console.log('ok')";

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// 一个完好的包：入口和一个脚本都在；清单另登记了一个没写到盘上的 Worker 文件。
fn package() -> (tempfile::TempDir, BTreeMap<String, String>) {
    let temp = tempfile::tempdir().expect("tempdir");
    for (relative, bytes) in [(ENTRY, ENTRY_BYTES), (SCRIPT, SCRIPT_BYTES)] {
        let path = temp.path().join(relative);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("dir");
        std::fs::write(path, bytes).expect("file");
    }
    let files = BTreeMap::from([
        (ENTRY.to_string(), sha256(ENTRY_BYTES)),
        (SCRIPT.to_string(), sha256(SCRIPT_BYTES)),
        (WORKER.to_string(), sha256(b"worker")),
    ]);
    (temp, files)
}

fn kind(result: Result<(), PackageProblem>) -> &'static str {
    result.expect_err("should fail").kind
}

#[test]
fn an_intact_package_passes_and_files_outside_ui_are_not_checked() {
    let (temp, files) = package();
    assert_eq!(check_package(temp.path(), ENTRY, &files), Ok(()));
    assert_eq!(check_package(temp.path(), "index.html", &files), Ok(()));
}

#[test]
fn a_renamed_or_changed_entry_is_reported() {
    let (temp, files) = package();
    let entry = temp.path().join(ENTRY);
    std::fs::write(&entry, b"tampered").expect("tamper");
    assert_eq!(
        kind(check_package(temp.path(), ENTRY, &files)),
        ENTRY_INVALID
    );
    std::fs::rename(&entry, temp.path().join("payload/ui/index.bak")).expect("rename");
    let problem = check_package(temp.path(), ENTRY, &files).expect_err("missing entry");
    assert_eq!(problem.kind, ENTRY_INVALID);
    assert_eq!(problem.path, "index.html");
}

#[test]
fn a_missing_package_directory_is_reported() {
    let (temp, files) = package();
    let gone = temp.path().join("deleted");
    assert_eq!(kind(check_package(&gone, ENTRY, &files)), ENTRY_INVALID);
}

#[test]
fn a_missing_ui_file_other_than_the_entry_is_reported() {
    let (temp, files) = package();
    std::fs::remove_file(temp.path().join(SCRIPT)).expect("remove");
    let problem = check_package(temp.path(), ENTRY, &files).expect_err("missing script");
    assert_eq!(problem.kind, FILE_MISSING);
    assert_eq!(problem.path, "assets/app.js");
}

#[test]
fn an_entry_absent_from_the_manifest_is_reported() {
    let (temp, mut files) = package();
    files.remove(ENTRY);
    assert_eq!(
        kind(check_package(temp.path(), ENTRY, &files)),
        ENTRY_NOT_LISTED
    );
}

#[test]
fn unsafe_paths_are_reported() {
    let (temp, mut files) = package();
    files.insert("payload/ui/../escape.html".to_string(), sha256(b"x"));
    assert_eq!(kind(check_package(temp.path(), ENTRY, &files)), UNSAFE_PATH);
    files.insert("payload/ui/../escape.html".to_string(), sha256(ENTRY_BYTES));
    assert_eq!(
        kind(check_package(
            temp.path(),
            "payload/ui/../escape.html",
            &files
        )),
        UNSAFE_PATH
    );
}

#[test]
fn the_service_reports_package_files_missing_until_the_package_is_back() {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    let files = BTreeMap::from([(ENTRY.to_string(), sha256(ENTRY_BYTES))]);
    let result = service.ensure_package("example.missing", "1.0.0", ENTRY, &files);
    assert!(matches!(
        result,
        Err(PluginWorkspaceError::PackageFilesMissing)
    ));
    let package = root
        .path()
        .join("plugin")
        .join("example.missing")
        .join("1.0.0");
    std::fs::create_dir_all(package.join("payload/ui")).expect("ui dir");
    std::fs::write(package.join(ENTRY), ENTRY_BYTES).expect("entry");
    service
        .ensure_package("example.missing", "1.0.0", ENTRY, &files)
        .expect("intact package opens");
}
