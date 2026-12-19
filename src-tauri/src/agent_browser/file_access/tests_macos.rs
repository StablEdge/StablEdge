//! macOS 的 `file://` 转换用例（保护清单 §51）：domode 的 `tests.rs` 按 Windows 盘符写，
//! 这里覆盖 mac 分支的绝对 POSIX 路径口径；UNC / 设备 / 编码分隔符的拒绝两边共用。

use super::url::{check_drive_prefix, check_local_path, file_url_to_path};
use std::path::{Path, PathBuf};

#[test]
fn accepts_absolute_posix_paths_and_whatwg_normalisations() {
    let expected = PathBuf::from("/Users/demo/a.txt");
    for raw in [
        "file:///Users/demo/a.txt",
        "FILE:///Users/demo/a.txt",
        "file://localhost/Users/demo/a.txt",
        "file:///Users/demo/sub/../a.txt",
        "file:///Users/demo/%2e%2e/demo/a.txt",
    ] {
        assert_eq!(file_url_to_path(raw).as_deref(), Ok(expected.as_path()), "{raw}");
    }
    assert_eq!(
        file_url_to_path("file:///Users/demo/my%20dir/%E6%8A%A5%E5%91%8A.html"),
        Ok(PathBuf::from("/Users/demo/my dir/报告.html"))
    );
    // 根下一段也是绝对路径（Windows 侧要求盘符后有根，mac 没有这一层）。
    assert_eq!(file_url_to_path("file:///Users"), Ok(PathBuf::from("/Users")));
}

#[test]
fn rejects_hosts_device_forms_and_encoded_separators() {
    for raw in [
        "file://server/share/a.txt",
        "file:////server/share/a.txt",
        "file://///server/share/a.txt",
        "file:///Users/demo%2fa.txt",
        "file:///Users/demo%00a.txt",
        "file:///Users/de*mo/a.txt",
        "file:///Users/de%3Fmo/a.txt",
        "https:///Users/demo/a.txt",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw}");
    }
}

#[test]
fn prefix_and_local_checks_require_an_absolute_root() {
    assert!(check_drive_prefix(Path::new("/Users/demo/a.txt")).is_ok());
    assert!(check_drive_prefix(Path::new("Users/demo/a.txt")).is_err());
    assert!(check_drive_prefix(Path::new("")).is_err());
    assert!(check_local_path(Path::new("/Users/demo/a.txt")).is_ok());
    assert!(check_local_path(Path::new("relative/a.txt")).is_err());
    assert!(check_local_path(Path::new("/Users/../etc/passwd")).is_err());
    assert!(check_local_path(Path::new("/Users/demo/a\u{7}.txt")).is_err());
    // APFS 上末尾点 / 空格不产生别名，允许。
    assert!(check_local_path(Path::new("/Users/demo/notes.")).is_ok());
}
