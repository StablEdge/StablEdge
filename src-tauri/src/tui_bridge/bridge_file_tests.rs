use super::*;

const BODY: &[u8] = br#"{"version":1,"port":1,"token":"t","pid":1}"#;
/// 上次没改名成功留下的临时文件内容，比 [`BODY`] 长。
const STALE_BODY: &[u8] = b"stale leftover from a previous run, longer than BODY";

#[test]
fn writes_through_tmp_and_leaves_no_tmp() {
    let dir = tempfile::tempdir().unwrap();
    write_in(dir.path(), BODY).unwrap();
    assert_eq!(std::fs::read(dir.path().join(BRIDGE_FILE)).unwrap(), BODY);
    assert!(!dir.path().join(BRIDGE_FILE_TMP).exists());
    // 写到的就是 `path_in` 推出的位置（宿主锁据此放在同目录）。
    assert!(path_in(dir.path()).is_file());
    // 再写一次（宿主重启）照样覆盖。
    write_in(dir.path(), b"{}").unwrap();
    assert_eq!(std::fs::read(dir.path().join(BRIDGE_FILE)).unwrap(), b"{}");
}

#[test]
fn owner_is_read_from_pid_field() {
    assert!(written_by(BODY, 1));
    assert!(!written_by(BODY, 2));
    assert!(!written_by(b"{}", 1));
    assert!(!written_by(b"not json", 1));
}

#[test]
fn exit_removes_only_own_bridge_file() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(BRIDGE_FILE);
    std::fs::write(&file, BODY).unwrap();
    // 别的宿主写的（pid 不同）：不动。
    remove_if_written_by(&file, 2);
    assert!(file.exists());
    remove_if_written_by(&file, 1);
    assert!(!file.exists());
    // 文件已经没了也不出错。
    remove_if_written_by(&file, 1);
}

#[test]
fn stale_tmp_is_replaced_not_reused() {
    let dir = tempfile::tempdir().unwrap();
    // 上次留下的临时文件（内容比新的长）：要删掉重建，不能在它上面接着写。
    let stale = dir.path().join(BRIDGE_FILE_TMP);
    std::fs::write(&stale, STALE_BODY).unwrap();
    write_in(dir.path(), BODY).unwrap();
    assert_eq!(std::fs::read(dir.path().join(BRIDGE_FILE)).unwrap(), BODY);
    assert!(!stale.exists());
}

#[cfg(unix)]
#[test]
fn bridge_file_is_private_even_over_a_stale_tmp() {
    use std::os::unix::fs::PermissionsExt;
    const MODE_BITS: u32 = 0o777;
    const LOOSE_MODE: u32 = 0o664;
    let dir = tempfile::tempdir().unwrap();
    // 上次留下的临时文件权限宽：要删掉重建，不能沿用。
    let stale = dir.path().join(BRIDGE_FILE_TMP);
    std::fs::write(&stale, b"old").unwrap();
    std::fs::set_permissions(&stale, std::fs::Permissions::from_mode(LOOSE_MODE)).unwrap();
    write_in(dir.path(), BODY).unwrap();
    let mode = std::fs::metadata(dir.path().join(BRIDGE_FILE))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & MODE_BITS, BRIDGE_FILE_MODE);
}
