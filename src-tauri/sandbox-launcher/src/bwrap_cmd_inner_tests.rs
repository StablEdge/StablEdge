//! 传给内层的那一段参数（`--` 之后）。bwrap 自身选项的测试在 bwrap_cmd_tests.rs。

use super::test_support::*;
use super::*;

#[test]
fn separator_is_followed_by_self_inner() {
    let argv = argv_with(&["--rx", "/usr"]);
    let rest = after_separator(&argv);
    assert_eq!(rest[0], SELF);
    assert_eq!(rest[1], "inner");
    assert_eq!(rest[rest.len() - 2..], ["--", "/usr/bin/true"]);
}

#[test]
fn duplicate_rules_are_passed_to_inner_verbatim() {
    let argv = argv_with(&["--ro", "/etc", "--ro", "/etc/", "--rx", "/etc"]);
    let inner = after_separator(&argv);
    let ro_etc = inner
        .windows(2)
        .filter(|w| w[0] == "--ro" && w[1] == "/etc")
        .count();
    assert_eq!(ro_etc, 2, "内层规则原样传递，不去重");
    assert!(has_pair(inner, "--rx", "/etc"));
}

#[test]
fn inner_gets_fixed_proc_and_dev_rules_after_caller_rules() {
    let argv = argv_with(&["--rw", "/tmp/work"]);
    let inner = after_separator(&argv);
    let caller = pair_index(inner, "--rw", "/tmp/work").expect("调用方规则");
    let net = pair_index(inner, "--net", "deny").expect("--net deny");
    for (option, path) in FIXED_INNER_RULES {
        let at = pair_index(inner, option, path).unwrap_or_else(|| panic!("缺 {option} {path}"));
        assert!(caller < at && at < net, "{option} {path} 的位置不对");
    }
    for path in ["/proc", "/dev/null", "/dev/zero", "/dev/full"] {
        assert!(inner.iter().any(|a| a == path), "缺 {path}");
    }
    assert!(has_pair(inner, "--ro", "/dev/random"));
    assert!(has_pair(inner, "--ro", "/dev/urandom"));
    // 没给 --shm-dir 时，/dev/shm 既不绑也不放行（给了的情形在 bwrap_cmd_shm_tests.rs）。
    for absent in ["/dev/shm", "/dev/pts", "/dev/tty"] {
        assert!(!argv.iter().any(|a| a == absent), "{absent} 不应放行");
    }
}

#[test]
fn rlimits_only_when_given() {
    let argv = argv_with(&[]);
    assert!(!argv.iter().any(|a| a.starts_with("--rlimit")));

    let argv = argv_with(&["--rlimit-cpu", "30"]);
    let inner = after_separator(&argv);
    assert!(has_pair(inner, "--rlimit-cpu", "30"));
    assert!(!argv
        .iter()
        .any(|a| a == "--rlimit-as" || a == "--rlimit-data" || a == "--rlimit-nproc"));
    assert!(!bwrap_part(&argv).iter().any(|a| a.starts_with("--rlimit")));

    let argv = argv_with(&[
        "--rlimit-as",
        "100",
        "--rlimit-data",
        "200",
        "--rlimit-cpu",
        "3",
        "--rlimit-nproc",
        "20",
    ]);
    let inner = after_separator(&argv);
    assert!(has_pair(inner, "--rlimit-as", "100"));
    assert!(has_pair(inner, "--rlimit-data", "200"));
    assert!(has_pair(inner, "--rlimit-cpu", "3"));
    assert!(has_pair(inner, "--rlimit-nproc", "20"));
}

#[test]
fn nproc_is_passed_to_inner_not_to_bwrap() {
    // 进程数上限由内层在新的 user namespace 里设（计数范围见 rlimit.rs），
    // 不能变成 bwrap 的选项：bwrap 没有这个选项，也不该在宿主这一侧设。
    let argv = argv_with(&["--rlimit-nproc", "20"]);
    let inner = after_separator(&argv);
    let at = pair_index(inner, "--rlimit-nproc", "20").expect("内层应收到 --rlimit-nproc");
    let end = inner.iter().position(|a| a == "--").expect("内层应有 --");
    assert!(at < end, "--rlimit-nproc 必须在内层的 -- 之前");
    assert!(!bwrap_part(&argv).iter().any(|a| a == "--rlimit-nproc"));
}

#[test]
fn env_pass_never_reaches_any_command_line() {
    // 变量名和值都不进 bwrap 或内层的命令行：环境由外层 execve 直接给出。
    let argv = argv_with(&["--env-pass", "SBX_SECRET_NAME"]);
    assert!(!argv.iter().any(|a| a.contains("SBX_SECRET_NAME")));
    assert!(!argv.iter().any(|a| a == "--env-pass" || a == "--setenv"));
}
