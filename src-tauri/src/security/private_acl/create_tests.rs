//! 建出来的目录和文件能通过核对；照默认权限建的、或权限被放宽的，核对不过。

use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};

use super::check::{verify_dir, verify_file};
use super::create::{create_private_dir, create_private_file};
use super::open_private_file;

const SAMPLE: &[u8] = b"{\"version\":1,\"entries\":{}}";

#[test]
fn private_dir_passes_its_own_check() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("nested").join("credentials");
    create_private_dir(&dir).expect("create dir");
    verify_dir(&dir).expect("fresh private dir must pass");
}

#[test]
fn creating_an_existing_private_dir_only_rechecks_it() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("credentials");
    create_private_dir(&dir).expect("first create");
    create_private_dir(&dir).expect("second create re-checks and succeeds");
}

/// 已经存在、按默认权限（继承上层）建的目录不收下，也不替用户改。
#[test]
fn existing_default_dir_is_refused_not_repaired() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("credentials");
    fs::create_dir(&dir).expect("plain dir");
    let error = create_private_dir(&dir).expect_err("inherited dir must be refused");
    assert_eq!(error.kind(), ErrorKind::PermissionDenied);
    let again = verify_dir(&dir).expect_err("still refused: nothing was repaired");
    assert_eq!(again.kind(), ErrorKind::PermissionDenied);
}

#[test]
fn private_file_round_trips_through_the_checked_open() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("credentials");
    create_private_dir(&dir).expect("dir");
    let path = dir.join("svc.json");
    let mut file = create_private_file(&path).expect("create file");
    verify_file(&file).expect("fresh private file must pass");
    file.write_all(SAMPLE).expect("write");
    drop(file);

    let mut text = Vec::new();
    open_private_file(&path)
        .expect("checked open")
        .read_to_end(&mut text)
        .expect("read");
    assert_eq!(text, SAMPLE);
}

#[test]
fn private_file_refuses_to_overwrite() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("svc.json");
    drop(create_private_file(&path).expect("first create"));
    let error = create_private_file(&path).expect_err("create_new semantics");
    assert_eq!(error.kind(), ErrorKind::AlreadyExists);
}

/// 写临时文件再改名替换：目标沿用临时文件的描述符，替换后仍能通过核对。
#[test]
fn rename_over_target_keeps_the_private_descriptor() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("credentials");
    create_private_dir(&dir).expect("dir");
    let target = dir.join("svc.json");
    let staging = dir.join(".svc.json.tmp");
    drop(create_private_file(&target).expect("target"));
    let mut file = create_private_file(&staging).expect("staging");
    file.write_all(SAMPLE).expect("write");
    drop(file);
    fs::rename(&staging, &target).expect("replace");
    open_private_file(&target).expect("replaced file must still pass");
}

/// 在私有目录里用普通方式建的文件带继承来的 ACE，不收。
#[test]
fn file_written_without_private_descriptor_is_refused() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dir = temp.path().join("credentials");
    create_private_dir(&dir).expect("dir");
    let path = dir.join("svc.json");
    fs::write(&path, SAMPLE).expect("plain write");
    let error = open_private_file(&path).expect_err("inherited entries must be refused");
    assert_eq!(error.kind(), ErrorKind::PermissionDenied);
}

/// 临时目录里按默认权限建的文件（继承 %TEMP% 的权限）同样不收。
#[test]
fn default_file_outside_private_dir_is_refused() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("svc.json");
    fs::write(&path, SAMPLE).expect("plain write");
    let file = File::open(&path).expect("open");
    let error = verify_file(&file).expect_err("default descriptor must be refused");
    assert_eq!(error.kind(), ErrorKind::PermissionDenied);
}
