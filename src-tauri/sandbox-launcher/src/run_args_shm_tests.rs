//! `run` 的 `--shm-dir` 选项：只查写法。目录本身的检查在 shm_dir_tests.rs。

use super::*;

const TAIL: [&str; 6] = ["--net", "deny", "--cwd", "/tmp/work", "--", "/usr/bin/true"];

fn parse_with(extra: &[&str]) -> Result<RunArgs, SbxError> {
    let items = extra.iter().chain(TAIL.iter()).map(OsString::from);
    parse_run(items.collect())
}

fn assert_rejected(extra: &[&str]) {
    match parse_with(extra) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}，参数 {extra:?}"),
    }
}

#[test]
fn shm_dir_defaults_to_none() {
    let parsed = parse_with(&["--rw", "/tmp/work"]).expect("应能解析");
    assert_eq!(parsed.shm_dir, None);
}

#[test]
fn shm_dir_is_parsed_and_normalized() {
    let parsed = parse_with(&["--shm-dir", "/var//cache/app/shm/"]).expect("应能解析");
    assert_eq!(parsed.shm_dir, Some(PathBuf::from("/var/cache/app/shm")));
    // 它不混进 --rw：外层单独绑到 /dev/shm，不按原路径出现在沙箱里。
    assert!(parsed.inner.rw.is_empty());
}

#[test]
fn shm_dir_can_be_given_only_once() {
    assert_rejected(&["--shm-dir", "/var/a", "--shm-dir", "/var/b"]);
    // 两次给同一个也不行：选项的含义是「就这一个」。
    assert_rejected(&["--shm-dir", "/var/a", "--shm-dir", "/var/a"]);
}

#[test]
fn shm_dir_needs_a_value() {
    let items = ["--net", "deny", "--cwd", "/tmp", "--shm-dir"];
    match parse_run(items.iter().map(OsString::from).collect()) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}"),
    }
    assert_rejected(&["--shm-dir", ""]);
}

#[test]
fn shm_dir_follows_the_bind_path_rules() {
    // 和 --ro / --rx / --rw 同一套：绝对路径，不含 . 和 ..，不是 /，不在 /proc、/dev 下面。
    for path in [
        "var/shm",
        "/var/../shm",
        "/var/./shm",
        "/",
        "/proc/self",
        "/dev",
        // 宿主的 /dev/shm 不能原样给沙箱。
        "/dev/shm",
        "/dev/shm/sub",
    ] {
        assert_rejected(&["--shm-dir", path]);
    }
}

#[test]
fn shm_dir_must_not_overlap_executable_paths() {
    // 三种情形都会让写进 /dev/shm 的文件可以执行。
    assert_rejected(&["--rx", "/opt/tool", "--shm-dir", "/opt/tool"]);
    assert_rejected(&["--rx", "/opt/tool", "--shm-dir", "/opt/tool/shm"]);
    assert_rejected(&["--rx", "/opt/tool/bin", "--shm-dir", "/opt/tool"]);
    // 选项的先后不影响结论。
    assert_rejected(&["--shm-dir", "/opt/tool/shm", "--rx", "/opt/tool"]);
    // 按分量比较：/opt/tool-shm 不在 /opt/tool 下面。
    let parsed = parse_with(&["--rx", "/opt/tool", "--shm-dir", "/opt/tool-shm"]);
    assert!(parsed.is_ok(), "{parsed:?}");
}

#[test]
fn shm_dir_may_overlap_readable_and_writable_paths() {
    // 宿主的常见放法：每次调用一个可写的临时目录，shm 是它的子目录。
    let extra = ["--rw", "/var/app/call", "--shm-dir", "/var/app/call/shm"];
    let parsed = parse_with(&extra).expect("应能解析");
    assert_eq!(parsed.shm_dir, Some(PathBuf::from("/var/app/call/shm")));
    assert_eq!(parsed.inner.rw, vec![PathBuf::from("/var/app/call")]);
    let parsed = parse_with(&["--ro", "/var/cache", "--shm-dir", "/var/cache/shm"]);
    assert!(parsed.is_ok(), "{parsed:?}");
}
