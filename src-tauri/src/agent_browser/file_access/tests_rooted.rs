//! 没有盘符的系统（Linux、macOS）的路径形态：从根起头，段名里只拒控制字符。
//! 这里只验 URL 怎么变成路径，不碰文件系统；范围判定的用例在 `tests.rs` 后半和 fs_guard 那边。

use super::*;
use std::path::{Component, PathBuf};

#[test]
fn accepts_absolute_paths_and_whatwg_normalisations() {
    let expected = PathBuf::from("/home/u/a.txt");
    for raw in [
        "file:///home/u/a.txt",
        "file://localhost/home/u/a.txt",
        "FILE:///home/u/a.txt",
        "file:///home/u/sub/%2e%2e/a.txt",
        "file:///home/u/sub/../a.txt",
        "  file:///home/u/a.txt  ",
    ] {
        assert_eq!(file_url_to_path(raw).unwrap(), expected, "{raw}");
    }
    assert_eq!(
        file_url_to_path("file:///home/my%20dir/a.txt").unwrap(),
        PathBuf::from("/home/my dir/a.txt")
    );
}

/// URL 解析对 `file:` 一律把反斜杠当斜杠，所以名字里真带反斜杠的文件用地址指不到它；
/// 写成 `%5c` 也不收（各系统都拒编码过的分隔符）。
#[test]
fn backslash_is_a_separator_here_too() {
    let path = file_url_to_path(r"file:///home\u\a.txt").unwrap();
    assert_eq!(path, PathBuf::from("/home/u/a.txt"));
    assert!(file_url_to_path("file:///home/u/a%5cb.txt").is_err());
}

#[test]
fn dot_dot_never_survives_conversion() {
    let path = file_url_to_path("file:///home/u/../../../etc/passwd").unwrap();
    assert!(!path.components().any(|c| c == Component::ParentDir));
    assert_eq!(path, PathBuf::from("/etc/passwd"));
}

/// 根目录和根下面的一层在这类系统上是正常的绝对路径（Windows 上这几种写法缺盘符，会被拒）。
/// 收下只表示形态合规，能不能打开还要过范围判定。
#[test]
fn root_and_first_level_paths_are_well_formed() {
    assert_eq!(file_url_to_path("file:///").unwrap(), PathBuf::from("/"));
    let first_level = file_url_to_path("file:///a.txt").unwrap();
    assert_eq!(first_level, PathBuf::from("/a.txt"));
}

/// Windows 上是设备名、备用数据流、会被悄悄去掉的末尾点和空格；这类系统上都是普通名字。
#[test]
fn names_that_are_special_only_on_windows_are_plain_here() {
    for (raw, expected) in [
        ("file:///home/u/CON", "/home/u/CON"),
        ("file:///home/u/nul.txt", "/home/u/nul.txt"),
        ("file:///home/u/a.txt:stream", "/home/u/a.txt:stream"),
        ("file:///home/u/dir./a.txt", "/home/u/dir./a.txt"),
        ("file:///home/u/dir%20/a.txt", "/home/u/dir /a.txt"),
        ("file:///home/u/a*.txt", "/home/u/a*.txt"),
    ] {
        let path = file_url_to_path(raw).unwrap();
        assert_eq!(path, PathBuf::from(expected), "{raw}");
    }
}

#[test]
fn rejects_control_characters_in_names() {
    for raw in [
        "file:///home/u/a%0Ab.txt",
        "file:///home/u/a%0Db.txt",
        "file:///home/u/a%07b.txt",
        "file:///home/u/%1B%5B2J/a.txt",
    ] {
        let err = file_url_to_path(raw).unwrap_err();
        assert!(err.contains("control character"), "{raw}: {err}");
    }
}

#[test]
fn path_root_check_wants_a_rooted_path() {
    assert!(check_path_root(Path::new("/home/u/a.txt")).is_ok());
    assert!(check_path_root(Path::new("/")).is_ok());
    for raw in [
        "home/u/a.txt",
        "./a.txt",
        "../a.txt",
        "",
        r"\\server\share\a.txt",
        r"C:\dir\a.txt",
    ] {
        assert!(check_path_root(Path::new(raw)).is_err(), "{raw}");
    }
}
