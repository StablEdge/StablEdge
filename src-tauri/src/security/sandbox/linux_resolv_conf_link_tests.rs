//! 跟链接用的两个小零件：按链接里写的文字算它指向哪里、从磁盘读一个链接里写的文字。
//! 怎么决定交不交进沙箱的用例在 `linux_resolv_conf_tests.rs`。

use std::path::{Path, PathBuf};

use super::{link_target, read_link_on_disk, RESOLV_CONF};

/// 三台看过的系统上链接里写的文字和它指到的真实文件。
const RESOLVED_LINK_TEXT: &str = "../run/systemd/resolve/stub-resolv.conf";
const RESOLVED_STUB: &str = "/run/systemd/resolve/stub-resolv.conf";

#[test]
fn link_target_is_computed_from_the_text_alone() {
    let link = Path::new(RESOLV_CONF);
    for (text, expected) in [
        (RESOLVED_LINK_TEXT, RESOLVED_STUB),
        ("/run/x/resolv.conf", "/run/x/resolv.conf"),
        ("other.conf", "/etc/other.conf"),
        ("./a/./b.conf", "/etc/a/b.conf"),
        ("a/../b.conf", "/etc/b.conf"),
        // 退过了根还是根。
        ("../../../run/r.conf", "/run/r.conf"),
        ("/run//x/../y.conf", "/run/y.conf"),
    ] {
        assert_eq!(
            link_target(link, Path::new(text)),
            PathBuf::from(expected),
            "{text}"
        );
    }
    assert_eq!(
        link_target(Path::new("/etc/alternatives/r.conf"), Path::new("../x")),
        PathBuf::from("/etc/x")
    );
}

#[test]
fn read_link_on_disk_gives_the_text_of_a_link_only() {
    let dir = tempfile::tempdir().expect("tempdir");
    let file = dir.path().join("stub-resolv.conf");
    std::fs::write(&file, "nameserver 127.0.0.53\n").expect("write");
    let link = dir.path().join("resolv.conf");
    std::os::unix::fs::symlink("../run/x/stub-resolv.conf", &link).expect("symlink");

    // 返回的是链接里写的文字本身，不解开、不管它指的东西在不在。
    assert_eq!(
        read_link_on_disk(&link),
        Some(PathBuf::from("../run/x/stub-resolv.conf"))
    );
    assert_eq!(read_link_on_disk(&file), None);
    assert_eq!(read_link_on_disk(&dir.path().join("missing")), None);
}
