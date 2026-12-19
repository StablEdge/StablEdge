//! Windows 的路径形态（盘符、设备名、备用数据流）。用例原样来自 `tests.rs`，只有
//! `check_drive_prefix` 跟着改名成了 `check_path_root`。

use super::*;
use std::path::{Component, PathBuf};

#[test]
fn accepts_plain_drive_paths_and_whatwg_normalisations() {
    let expected = PathBuf::from(r"C:\dir\a.txt");
    for raw in [
        "file:///C:/dir/a.txt",
        "file://localhost/C:/dir/a.txt",
        "FILE:///C:/dir/a.txt",
        r"file:///C:\dir\a.txt",
        "file:///C:/dir/sub/%2e%2e/a.txt",
        "file:///C:/dir/sub/../a.txt",
        "  file:///C:/dir/a.txt  ",
    ] {
        assert_eq!(file_url_to_path(raw).unwrap(), expected, "{raw}");
    }
    assert_eq!(
        file_url_to_path("file:///C:/my%20dir/a.txt").unwrap(),
        PathBuf::from(r"C:\my dir\a.txt")
    );
}

#[test]
fn dot_dot_never_survives_conversion() {
    let path = file_url_to_path("file:///C:/a/../../../Windows/win.ini").unwrap();
    assert!(!path.components().any(|c| c == Component::ParentDir));
    assert_eq!(path, PathBuf::from(r"C:\Windows\win.ini"));
}

#[test]
fn rejects_hosts_device_paths_and_relative_forms() {
    for raw in [
        "file://server/share/a.txt",
        "file:////server/share/a.txt",
        "file://///server/share/a.txt",
        r"file:///\\server\share\a.txt",
        "file:////?/C:/a.txt",
        "file:////./C:/a.txt",
        "file:///C:",
        "file:///a.txt",
        "file:///",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw} must be rejected");
    }
}

#[test]
fn drive_prefix_check_rejects_device_namespace_and_unc() {
    assert!(check_path_root(Path::new(r"C:\dir\a.txt")).is_ok());
    assert!(check_path_root(Path::new(r"\\?\C:\dir\a.txt")).is_ok());
    for raw in [
        r"\\.\C:\a.txt",
        r"\\.\pipe\x",
        r"\\?\UNC\server\share\a.txt",
        r"\\?\GLOBALROOT\Device\HarddiskVolume1\a.txt",
        r"\\server\share\a.txt",
        r"dir\a.txt",
    ] {
        assert!(check_path_root(Path::new(raw)).is_err(), "{raw}");
    }
}

#[test]
fn rejects_streams_aliases_and_device_names() {
    for raw in [
        "file:///C:/dir/a.txt%3A%3A$DATA",
        "file:///C:/dir/a.txt:stream",
        "file:///C:/dir./a.txt",
        "file:///C:/dir%20/a.txt",
        "file:///C:/dir/a.txt.",
        "file:///C:/CON",
        "file:///C:/dir/nul.txt",
        "file:///C:/dir/com1",
        "file:///C:/dir/a*.txt",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw} must be rejected");
    }
}
