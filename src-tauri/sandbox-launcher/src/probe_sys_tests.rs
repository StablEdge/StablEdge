use std::path::PathBuf;

use super::*;
use crate::run_args::parse_run;

const SELF: &str = "/opt/stabledge/stabledge-sandbox";
/// wait(2) 的原始状态：退出码在高 8 位，结束进程的信号在低 7 位。
const RAW_EXIT_1: i32 = 1 << 8;
const RAW_SIGKILL: i32 = libc::SIGKILL;

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn status(raw: i32) -> String {
    describe_status(ExitStatus::from_raw(raw))
}

#[test]
fn numbers_are_parsed_strictly() {
    assert_eq!(parse_number("1\n"), Some(1));
    assert_eq!(parse_number("0"), Some(0));
    assert_eq!(parse_number("62000\n"), Some(62_000));
    for bad in ["", "\n", "-1", "yes", "1 2"] {
        assert_eq!(parse_number(bad), None, "{bad:?}");
    }
}

#[test]
fn missing_sysctl_reads_as_none() {
    assert_eq!(read_number("/proc/sys/stabledge-sbx-no-such-sysctl"), None);
}

#[test]
fn labels_end_at_newline_or_nul() {
    let cases: [(&[u8], &str); 4] = [
        (b"unconfined\n", "unconfined"),
        (b"sbx (unconfined)\n", "sbx (unconfined)"),
        (b"firefox (enforce)\0junk", "firefox (enforce)"),
        (b"a\nusable=yes\n", "a"),
    ];
    for (raw, expected) in cases {
        assert_eq!(clean_label(raw).as_deref(), Some(expected));
    }
}

#[test]
fn empty_labels_read_as_none() {
    for raw in [&b""[..], &b"\n"[..], &b"  \n"[..], &b"\0"[..]] {
        assert_eq!(clean_label(raw), None);
    }
}

#[test]
fn long_labels_are_clipped() {
    let raw = vec![b'a'; LABEL_MAX_CHARS + 50];
    let label = clean_label(&raw).expect("应读到标签");
    assert_eq!(label.chars().count(), LABEL_MAX_CHARS);
}

#[test]
fn selftest_command_line_is_fixed() {
    let args = selftest_args(Path::new(SELF), |_| true);
    let expected = os(&[
        "run",
        "--rx",
        "/usr",
        "--rx",
        "/lib",
        "--rx",
        "/lib64",
        "--rx",
        SELF,
        "--net",
        "deny",
        "--cwd",
        "/",
        "--",
        SELF,
        "--version",
    ]);
    assert_eq!(args, expected);
}

#[test]
fn selftest_skips_system_dirs_that_do_not_exist() {
    let args = selftest_args(Path::new(SELF), |dir| dir == "/usr");
    let expected = os(&[
        "run",
        "--rx",
        "/usr",
        "--rx",
        SELF,
        "--net",
        "deny",
        "--cwd",
        "/",
        "--",
        SELF,
        "--version",
    ]);
    assert_eq!(args, expected);
}

#[test]
fn selftest_command_line_is_accepted_by_run() {
    // 自检走的是和宿主一样的 `run` 入口，命令行必须过得了它的参数校验。
    let mut args = selftest_args(Path::new(SELF), |_| true);
    assert_eq!(args.remove(0), OsString::from("run"));
    let parsed = parse_run(args).expect("自检命令行应通过 run 的参数校验");
    assert_eq!(parsed.cwd, PathBuf::from("/"));
    assert_eq!(parsed.inner.program, PathBuf::from(SELF));
    assert_eq!(parsed.inner.program_args, os(&["--version"]));
    assert!(parsed.inner.rw.is_empty(), "自检不给任何可写路径");
    assert!(parsed.env_pass.is_empty(), "自检不传任何环境变量");
}

#[test]
fn exit_status_is_described() {
    assert_eq!(status(RAW_EXIT_1), "退出码 1");
    assert_eq!(status(0), "退出码 0");
    let killed = format!("被信号 {} 结束", libc::SIGKILL);
    assert_eq!(status(RAW_SIGKILL), killed);
}

#[test]
fn selftest_passes_only_on_exact_version_line() {
    let good = format!("{VERSION_LINE}\n");
    let (result, detail) = judge_selftest(true, "退出码 0", good.as_bytes(), b"");
    assert_eq!(result, SelfTest::Ok);
    assert_eq!(detail, "");

    // 退出码不是 0 时，输出对了也不算。
    let (result, _) = judge_selftest(false, "退出码 1", good.as_bytes(), b"");
    assert_eq!(result, SelfTest::Failed);

    for stdout in ["", "stabledge-sandbox 0.0.0\n", "x\nstabledge-sandbox"] {
        let (result, detail) = judge_selftest(true, "退出码 0", stdout.as_bytes(), b"");
        assert_eq!(result, SelfTest::Failed, "{stdout:?}");
        assert_eq!(detail, "自检输出和预期不符（退出码 0）");
    }
}

#[test]
fn failed_selftest_quotes_first_stderr_line() {
    let stderr = b"\nbwrap: setting up uid map: Permission denied\nsecond line\n";
    let (result, detail) = judge_selftest(false, "退出码 1", b"", stderr);
    assert_eq!(result, SelfTest::Failed);
    assert_eq!(
        detail,
        "自检失败（退出码 1）：bwrap: setting up uid map: Permission denied"
    );

    let (_, detail) = judge_selftest(false, "被信号 9 结束", b"", b"");
    assert_eq!(detail, "自检失败（被信号 9 结束），stderr 没有输出");
}

#[test]
fn long_selftest_detail_is_clipped() {
    let stderr = "x".repeat(DETAIL_MAX_CHARS * 2);
    let (_, detail) = judge_selftest(false, "退出码 1", b"", stderr.as_bytes());
    assert_eq!(detail.chars().count(), DETAIL_MAX_CHARS);
}

#[test]
fn only_the_first_note_is_kept() {
    let mut detail = String::new();
    note(&mut detail, "第一条");
    note(&mut detail, "第二条");
    assert_eq!(detail, "第一条");

    let mut detail = String::new();
    note(&mut detail, &"长".repeat(DETAIL_MAX_CHARS + 1));
    assert_eq!(detail.chars().count(), DETAIL_MAX_CHARS);
}

#[test]
fn kernel_reports_a_landlock_abi() {
    // 和集成测试一样，要求跑测试的机器支持 Landlock；不支持时明确失败，不悄悄跳过。
    let abi = query_landlock_abi().expect("查询 Landlock 代数失败");
    assert!(abi >= 1, "Landlock 代数应不小于 1，实际 {abi}");
}
