use super::*;

use crate::args::NetPolicy;

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn parse(items: &[&str]) -> Result<RunArgs, SbxError> {
    parse_run(os(items))
}

fn assert_invalid(items: &[&str]) {
    match parse(items) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}，参数 {items:?}"),
    }
}

/// 在一条合法命令行里插入 `extra`，用来逐条验证某个选项被拒。
fn with_extra(extra: &[&str]) -> Vec<String> {
    let mut items: Vec<String> = extra.iter().map(|s| s.to_string()).collect();
    for s in ["--net", "deny", "--cwd", "/tmp/work", "--", "/usr/bin/true"] {
        items.push(s.to_string());
    }
    items
}

fn assert_extra_invalid(extra: &[&str]) {
    let items = with_extra(extra);
    let refs: Vec<&str> = items.iter().map(String::as_str).collect();
    assert_invalid(&refs);
}

#[test]
fn parses_full_run_command_line() {
    let parsed = parse(&[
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
        "--rlimit-cpu",
        "30",
        "--rlimit-nproc",
        "20",
        "--env-pass",
        "LANG",
        "--env-pass",
        "HOME",
        "--",
        "/usr/bin/python3",
        "-c",
        "print(1)",
    ])
    .expect("应能解析");
    assert_eq!(parsed.cwd, PathBuf::from("/tmp/work"));
    assert_eq!(parsed.env_pass, os(&["LANG", "HOME"]));
    assert_eq!(parsed.inner.rlimit_nproc, Some(20));
    assert_eq!(parsed.inner.ro, vec![PathBuf::from("/etc")]);
    assert_eq!(parsed.inner.rx, vec![PathBuf::from("/usr")]);
    assert_eq!(parsed.inner.rw, vec![PathBuf::from("/tmp/work")]);
    assert_eq!(parsed.inner.net, NetPolicy::Deny);
    assert_eq!(parsed.inner.rlimit_as, Some(1_073_741_824));
    assert_eq!(parsed.inner.rlimit_data, None);
    assert_eq!(parsed.inner.rlimit_cpu, Some(30));
    assert_eq!(parsed.inner.program, PathBuf::from("/usr/bin/python3"));
    assert_eq!(parsed.inner.program_args, os(&["-c", "print(1)"]));
}

#[test]
fn paths_are_normalized() {
    // 重复的 / 和末尾的 / 去掉，后面拼 bwrap 参数和去重都按规范写法比较。
    let parsed = parse(&[
        "--rx",
        "/usr//lib/",
        "--net",
        "deny",
        "--cwd",
        "/tmp//work/",
        "--",
        "/usr//bin/true",
    ])
    .expect("应能解析");
    assert_eq!(
        parsed.inner.rx[0].as_os_str().as_bytes(),
        b"/usr/lib".as_slice()
    );
    assert_eq!(parsed.cwd.as_os_str().as_bytes(), b"/tmp/work".as_slice());
    assert_eq!(
        parsed.inner.program.as_os_str().as_bytes(),
        b"/usr/bin/true".as_slice()
    );
}

#[test]
fn rejects_missing_cwd() {
    assert_invalid(&["--ro", "/etc", "--net", "deny", "--", "/usr/bin/true"]);
}

#[test]
fn rejects_duplicate_cwd() {
    assert_invalid(&[
        "--cwd",
        "/tmp/a",
        "--cwd",
        "/tmp/a",
        "--net",
        "deny",
        "--",
        "/usr/bin/true",
    ]);
}

#[test]
fn rejects_relative_or_missing_cwd_value() {
    assert_invalid(&["--cwd", "tmp", "--net", "deny", "--", "/usr/bin/true"]);
    assert_invalid(&["--cwd", "", "--net", "deny", "--", "/usr/bin/true"]);
    assert_invalid(&["--net", "deny", "--cwd"]);
}

#[test]
fn rejects_relative_paths() {
    for option in ["--ro", "--rx", "--rw"] {
        assert_extra_invalid(&[option, "etc"]);
    }
    assert_invalid(&["--net", "deny", "--cwd", "/tmp", "--", "python3"]);
}

#[test]
fn rejects_dot_and_dotdot_components() {
    for option in ["--ro", "--rx", "--rw"] {
        for path in ["/usr/../etc", "/usr/..", "/usr/./lib", "/usr/.", "/./usr"] {
            assert_extra_invalid(&[option, path]);
        }
    }
    for cwd in ["/tmp/../etc", "/tmp/./work", "/tmp/work/."] {
        assert_invalid(&["--net", "deny", "--cwd", cwd, "--", "/usr/bin/true"]);
    }
    for program in ["/usr/bin/../bin/true", "/usr/./bin/true"] {
        assert_invalid(&["--net", "deny", "--cwd", "/tmp", "--", program]);
    }
}

#[test]
fn dots_inside_names_are_allowed() {
    // 只拒绝整段是 . 或 .. 的分量，文件名里带点是正常的。
    let parsed = parse(&[
        "--ro",
        "/opt/app.d/..data",
        "--net",
        "deny",
        "--cwd",
        "/tmp/.work",
        "--",
        "/usr/bin/python3.12",
    ])
    .expect("应能解析");
    assert_eq!(parsed.inner.ro, vec![PathBuf::from("/opt/app.d/..data")]);
}

#[test]
fn rejects_root_and_reserved_bind_paths() {
    for option in ["--ro", "--rx", "--rw"] {
        for path in [
            "/",
            "//",
            "/proc",
            "/proc/cpuinfo",
            "/proc/self/fd",
            "/dev",
            "/dev/shm",
        ] {
            assert_extra_invalid(&[option, path]);
        }
    }
    // 任务书点名的三种组合。
    assert_extra_invalid(&["--rw", "/"]);
    assert_extra_invalid(&["--ro", "/proc/cpuinfo"]);
    assert_extra_invalid(&["--rx", "/dev"]);
}

#[test]
fn reserved_check_is_by_component() {
    let parsed = parse(&[
        "--ro",
        "/procfoo",
        "--rx",
        "/devices",
        "--net",
        "deny",
        "--cwd",
        "/tmp",
        "--",
        "/usr/bin/true",
    ])
    .expect("/procfoo、/devices 不在保留挂载点下面");
    assert_eq!(parsed.inner.ro, vec![PathBuf::from("/procfoo")]);
    assert_eq!(parsed.inner.rx, vec![PathBuf::from("/devices")]);
}

#[test]
fn rejects_unknown_options() {
    // 没有任何透传 bwrap 选项的途径。不认识的选项报单独的错误，说明里只有选项名。
    for extra in [
        &["--bind", "/a", "/a"][..],
        &["--bwrap-arg", "--cap-add"][..],
        &["--cap-add", "ALL"][..],
        &["--chdir", "/tmp"][..],
    ] {
        let items = with_extra(extra);
        let refs: Vec<&str> = items.iter().map(String::as_str).collect();
        match parse(&refs) {
            Err(SbxError::ArgUnknown(name)) => assert_eq!(name, extra[0]),
            other => panic!("期望 ArgUnknown，实际 {other:?}，参数 {extra:?}"),
        }
    }
    // 写法不像选项名的，仍是参数错误。
    assert_extra_invalid(&["--cwd=/tmp"]);
}

#[test]
fn shared_rules_still_apply() {
    // 和 inner 共用的校验在 run 下同样生效。
    assert_invalid(&["--cwd", "/tmp", "--", "/usr/bin/true"]);
    assert_invalid(&["--cwd", "/tmp", "--net", "allow", "--", "/usr/bin/true"]);
    assert_invalid(&["--cwd", "/tmp", "--net", "deny", "/usr/bin/true"]);
    assert_extra_invalid(&["--rlimit-as", "0"]);
    assert_extra_invalid(&["--rlimit-cpu", "1", "--rlimit-cpu", "1"]);
    assert_extra_invalid(&["--rlimit-nproc", "0"]);
    assert_extra_invalid(&["--rx", "/opt/tool", "--rw", "/opt/tool/out"]);
}

#[test]
fn env_pass_defaults_to_empty() {
    let parsed =
        parse(&["--net", "deny", "--cwd", "/tmp", "--", "/usr/bin/true"]).expect("应能解析");
    assert!(parsed.env_pass.is_empty());
}
