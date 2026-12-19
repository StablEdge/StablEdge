//! bwrap 自身的选项部分（`--` 之前），只用基线选项的情形。传给内层的参数在
//! bwrap_cmd_inner_tests.rs，按版本才加的选项在 bwrap_cmd_feature_tests.rs。

use super::test_support::*;
use super::*;

#[test]
fn full_command_line_is_exact() {
    let argv = argv_for(&[
        "--ro",
        "/etc",
        "--rx",
        "/usr",
        "--rw",
        "/tmp/work",
        "--net",
        "deny",
        "--cwd",
        "/tmp/work",
        "--rlimit-as",
        "1073741824",
        "--",
        "/usr/bin/python3",
        "-c",
        "print(1)",
    ]);
    let expected = [
        "bwrap",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--unshare-net",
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
        "/etc",
        "/etc",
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
        "--ro",
        "/etc",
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
        "--rlimit-as",
        "1073741824",
        "--",
        "/usr/bin/python3",
        "-c",
        "print(1)",
    ];
    assert_eq!(argv, expected);
}

#[test]
fn fixed_prefix_content_and_order() {
    let argv = argv_with(&[]);
    let prefix = [
        "bwrap",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        "--unshare-cgroup-try",
        "--unshare-net",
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
    ];
    assert_eq!(argv[..prefix.len()], prefix);
}

#[test]
fn binds_sorted_by_depth_then_bytes() {
    let argv = argv_with(&[
        "--rx",
        "/usr/lib/x/y",
        "--rx",
        "/usr",
        "--ro",
        "/a/b",
        "--rx",
        "/usr/lib",
        "--rw",
        "/b",
    ]);
    assert_eq!(
        binds(&argv),
        vec![
            bind("--bind", "/b"),
            bind("--ro-bind", "/usr"),
            bind("--ro-bind", "/a/b"),
            bind("--ro-bind", "/usr/lib"),
            bind("--ro-bind", SELF),
            bind("--ro-bind", "/usr/lib/x/y"),
        ]
    );
    // 通用性质：后面的绑定永远不是前面某个绑定的父目录。
    let list = binds(&argv);
    for (i, (_, later)) in list.iter().enumerate() {
        for (_, earlier) in &list[..i] {
            assert!(
                !Path::new(earlier).starts_with(later),
                "{later} 是 {earlier} 的父目录，却挂在它后面"
            );
        }
    }
}

#[test]
fn duplicate_paths_bind_once() {
    // 内层规则不去重，见 bwrap_cmd_inner_tests.rs。
    let argv = argv_with(&["--ro", "/etc", "--ro", "/etc/", "--rx", "/etc"]);
    let etc: Vec<_> = binds(&argv)
        .into_iter()
        .filter(|(_, p)| p == "/etc")
        .collect();
    assert_eq!(etc, vec![bind("--ro-bind", "/etc")]);
}

#[test]
fn read_only_plus_writable_becomes_writable() {
    for extra in [
        // --rx 和 --rw 落在同一路径在解析时就被拒绝（见 args.rs），这里只用 --ro。
        &["--ro", "/data", "--rw", "/data"][..],
        &["--rw", "/data", "--ro", "/data"][..],
        &["--rw", "/data/", "--ro", "/data"][..],
    ] {
        let argv = argv_with(extra);
        let data: Vec<_> = binds(&argv)
            .into_iter()
            .filter(|(_, p)| p == "/data")
            .collect();
        assert_eq!(data, vec![bind("--bind", "/data")], "输入 {extra:?}");
    }
}

fn count_self(argv: &[String]) -> usize {
    binds(argv).into_iter().filter(|(_, p)| p == SELF).count()
}

#[test]
fn self_bind_present_once() {
    let argv = argv_with(&[]);
    assert_eq!(binds(&argv), vec![bind("--ro-bind", SELF)]);

    // 调用方给了同一路径：以调用方的为准，不重复。
    let argv = argv_with(&["--rw", SELF]);
    assert_eq!(count_self(&argv), 1);
    assert!(binds(&argv).contains(&bind("--bind", SELF)));
    let argv = argv_with(&["--ro", SELF]);
    assert_eq!(count_self(&argv), 1);
    assert!(binds(&argv).contains(&bind("--ro-bind", SELF)));

    // 调用方给了父目录：两条都在，父目录在前。
    let argv = argv_with(&["--rx", "/opt/stabledge"]);
    assert_eq!(
        binds(&argv),
        vec![bind("--ro-bind", "/opt/stabledge"), bind("--ro-bind", SELF)]
    );
}

#[test]
fn remount_and_chdir_come_last() {
    let argv = argv_with(&["--rw", "/tmp/work"]);
    let part = bwrap_part(&argv);
    let n = part.len();
    assert_eq!(part[n - 4..], ["--remount-ro", "/", "--chdir", "/tmp/work"]);
    let last_bind = part
        .iter()
        .rposition(|a| a == "--bind" || a == "--ro-bind")
        .expect("应有绑定");
    assert!(last_bind < n - 4, "--remount-ro / 必须在所有绑定之后");
}

#[test]
fn security_invariants() {
    let argv = argv_with(&["--ro", "/etc", "--rx", "/usr", "--rw", "/tmp/work"]);
    assert!(
        !argv.iter().any(|a| a == "--cap-add"),
        "永远不能出现 --cap-add"
    );
    let part = bwrap_part(&argv);
    assert!(has_pair(part, "--cap-drop", "ALL"));
    for required in ["--unshare-user", "--unshare-pid", "--die-with-parent"] {
        assert!(part.iter().any(|a| a == required), "缺 {required}");
    }
    assert_eq!(after_separator(&argv)[1], "inner", "run 必须经过 inner");
    // 只用基线选项时，bubblewrap 0.6.1 没有的较新选项一个都不能出现（否则老系统上直接失败）。
    for newer in [
        "--disable-userns",
        "--size",
        "--perms",
        "--clearenv",
        "--chmod",
        "--overlay",
    ] {
        assert!(!part.iter().any(|a| a == newer), "不应使用 {newer}");
    }
}
