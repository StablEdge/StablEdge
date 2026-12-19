//! 按 bwrap 版本才加的选项：`--disable-userns`。
//! 只用基线选项的情形在 bwrap_cmd_tests.rs，`--shm-dir` 在 bwrap_cmd_shm_tests.rs。

use super::test_support::*;
use super::*;

fn count(seq: &[String], item: &str) -> usize {
    seq.iter().filter(|a| *a == item).count()
}

#[test]
fn full_command_line_with_disable_userns_is_exact() {
    let argv = argv_for_features(
        &[
            "--rx",
            "/usr",
            "--rw",
            "/tmp/work",
            "--net",
            "deny",
            "--cwd",
            "/tmp/work",
            "--",
            "/usr/bin/python3",
        ],
        WITH_DISABLE_USERNS,
    );
    let expected = [
        "bwrap",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--unshare-net",
        "--disable-userns",
        "--hostname",
        "stabledge-sandbox",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--ro-bind",
        "/usr",
        "/usr",
        "--bind",
        "/tmp/work",
        "/tmp/work",
        "--ro-bind",
        SELF,
        SELF,
        "--remount-ro",
        "/",
        "--chdir",
        "/tmp/work",
        "--",
        SELF,
        "inner",
        "--rx",
        "/usr",
        "--rw",
        "/tmp/work",
        "--ro",
        "/proc",
        "--rw",
        "/dev/null",
        "--rw",
        "/dev/zero",
        "--rw",
        "/dev/full",
        "--ro",
        "/dev/random",
        "--ro",
        "/dev/urandom",
        "--net",
        "deny",
        "--",
        "/usr/bin/python3",
    ];
    assert_eq!(argv, expected);
}

#[test]
fn disable_userns_is_one_bwrap_option_and_nothing_else() {
    let argv = argv_with_features(&["--rw", "/tmp/work"], WITH_DISABLE_USERNS);
    let part = bwrap_part(&argv);
    assert_eq!(count(part, "--disable-userns"), 1);
    // bwrap 要求它和 --unshare-user 一起出现。
    assert_eq!(count(part, "--unshare-user"), 1);
    // 它是 bwrap 自己的选项，不传给内层。
    assert_eq!(count(after_separator(&argv), "--disable-userns"), 0);
    // 它和 /dev/shm 无关：不给 --shm-dir 时照样不挂、不放行。
    assert!(!argv.iter().any(|a| a == SHM_PATH));

    // 去掉它以后和基线一字不差。
    let mut without = argv.clone();
    without.retain(|a| a != "--disable-userns");
    assert_eq!(without, argv_with(&["--rw", "/tmp/work"]));
}

#[test]
fn disable_userns_never_weakens_the_invariants() {
    let argv = argv_with_features(&["--ro", "/etc", "--rx", "/usr"], WITH_DISABLE_USERNS);
    let part = bwrap_part(&argv);
    assert!(!argv.iter().any(|a| a == "--cap-add"));
    assert!(has_pair(part, "--cap-drop", "ALL"));
    for required in ["--unshare-user", "--unshare-pid", "--die-with-parent"] {
        assert!(part.iter().any(|a| a == required), "缺 {required}");
    }
    assert_eq!(after_separator(&argv)[1], "inner", "run 必须经过 inner");
    // 其余较新选项仍然一律不用。
    for newer in ["--size", "--perms", "--clearenv", "--chmod", "--overlay"] {
        assert!(!part.iter().any(|a| a == newer), "不应使用 {newer}");
    }
}
