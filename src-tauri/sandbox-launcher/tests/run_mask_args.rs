//! `run` 的 `--mask`：写法不对、目录不能用（集成测试）。
//!
//! 这两类都在找 bwrap、建命名空间之前就失败，所以和 run_args.rs 一样不需要 user namespace，
//! 用 cargo 编出的二进制直接跑。真的遮住以后沙箱里看到什么，在 run_e2e_mask.rs（默认忽略）。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::path::Path;

use support::*;

/// 合法命令行的公共尾巴。
const TAIL: [&str; 6] = ["--net", "deny", "--cwd", "/tmp", "--", TRUE];

fn run_with(extra: &[&str]) -> std::process::Output {
    let mut args = vec!["run"];
    args.extend_from_slice(extra);
    args.extend_from_slice(&TAIL);
    run_raw(&args)
}

fn text(path: &Path) -> &str {
    path.to_str().expect("测试路径应是 UTF-8")
}

/// 写法上的错在碰文件系统之前就报，所以这些路径不需要存在。
#[test]
fn mask_option_errors_are_args_errors() {
    for extra in [
        // 不是绝对路径。
        &["--rw", "/srv", "--mask", "x"][..],
        // 不在任何交进沙箱的路径下面。
        &["--mask", "/srv/x"][..],
        &["--rw", "/srv", "--mask", "/opt/x"][..],
        // 又要给又要遮。
        &["--rw", "/srv", "--mask", "/srv"][..],
        // 一个在另一个下面。
        &["--rw", "/srv", "--mask", "/srv/a", "--mask", "/srv/a/b"][..],
        // 启动器自己提供的挂载点。
        &["--rw", "/srv", "--mask", "/dev/shm"][..],
    ] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
}

#[test]
fn inner_reports_mask_as_an_unknown_option() {
    let out = run_raw(&["inner", "--mask", "/var/a", "--net", "deny", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARG_UNKNOWN");
    let expected = "stabledge-sandbox: SBX_ARG_UNKNOWN: --mask\n";
    assert_eq!(stderr_text(&out), expected);
}

/// 目录不能用时不执行，也不替调用方把目录建出来。
#[test]
fn unusable_mask_dir_is_an_args_error_and_nothing_is_created() {
    let tmp = TempDir::new("mask-dir");
    let root = tmp.path();
    let real = tmp.subdir("real");
    std::fs::create_dir(real.join("app")).expect("建测试目录");
    let missing = root.join("missing");
    let missing_parent = root.join("cache").join("app");
    let file = root.join("file");
    std::fs::write(&file, b"x").expect("写测试文件");
    let link = root.join("link");
    std::os::unix::fs::symlink(&real, &link).expect("建符号链接");
    let below_link = link.join("app");

    for dir in [&missing, &missing_parent, &file, &link, &below_link] {
        let dir = text(dir);
        let out = run_with(&["--rw", text(root), "--mask", dir]);
        assert_failure(&out, 125, "SBX_ARGS_INVALID");
        assert!(stderr_text(&out).contains(dir), "说明里应带上路径");
        assert_eq!(stdout_text(&out), "");
    }
    assert!(!missing.exists(), "不存在的目录不应被建出来");
    assert!(!root.join("cache").exists(), "不存在的上级目录不应被建出来");
}
