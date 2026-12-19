//! `run` 子命令的参数错误（集成测试）。
//!
//! 参数校验在找 bwrap、建命名空间之前完成，所以这些用例不需要 user namespace，
//! 用 cargo 编出的二进制直接跑。合法的 `run` 调用会真的去执行 bwrap，放在
//! `run_e2e.rs` 里（默认忽略）。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use support::*;

/// 合法命令行的公共尾巴。
const TAIL: [&str; 6] = ["--net", "deny", "--cwd", "/tmp", "--", TRUE];

fn run_with(extra: &[&str]) -> std::process::Output {
    let mut args = vec!["run"];
    args.extend_from_slice(extra);
    args.extend_from_slice(&TAIL);
    run_raw(&args)
}

#[test]
fn missing_cwd_is_args_error() {
    let out = run_raw(&["run", "--ro", "/etc", "--net", "deny", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn duplicate_cwd_is_args_error() {
    let out = run_with(&["--cwd", "/tmp"]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn relative_paths_are_args_errors() {
    for extra in [&["--ro", "etc"][..], &["--rw", "tmp"][..]] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
    let out = run_raw(&["run", "--net", "deny", "--cwd", "tmp", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
    let out = run_raw(&["run", "--net", "deny", "--cwd", "/tmp", "--", "true"]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn dotdot_paths_are_args_errors() {
    for extra in [&["--rx", "/usr/../etc"][..], &["--ro", "/usr/./lib"][..]] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
    let out = run_raw(&["run", "--net", "deny", "--cwd", "/tmp/..", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn root_and_reserved_paths_are_args_errors() {
    for extra in [
        &["--rw", "/"][..],
        &["--ro", "/proc/cpuinfo"][..],
        &["--rx", "/dev"][..],
        &["--rw", "/dev/shm"][..],
    ] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
}

/// 不认识的选项：退出码仍是 125，错误码单独一个，stderr 就一行，说明部分只有选项名。宿主比启动器新、
/// 带了这一版没有的选项时，靠这一行知道是哪个。
#[test]
fn unknown_options_are_reported_by_name() {
    for extra in [
        &["--bogus"][..],
        &["--bind", "/a", "/a"][..],
        &["--cap-add", "ALL"][..],
        &["--bwrap", "/tmp/evil"][..],
    ] {
        let out = run_with(extra);
        assert_failure(&out, 125, "SBX_ARG_UNKNOWN");
        let expected = format!("stabledge-sandbox: SBX_ARG_UNKNOWN: {}\n", extra[0]);
        assert_eq!(stderr_text(&out), expected);
        assert_eq!(stdout_text(&out), "");
    }
}

#[test]
fn unrecognized_arguments_that_are_not_option_names_are_args_errors() {
    for extra in [&["--ro=/etc"][..], &["-r", "/etc"][..], &["stray"][..]] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
}

/// 测试进程里一定没有设置的变量名：用例自己 env_remove，不依赖外部环境。
const UNSET_VAR: &str = "STABLEDGE_SBX_IT_UNSET";
/// 重复点名用的变量：名字校验在取值之前，重复就报错，和它有没有设置无关。
const DUP_VAR: &str = "STABLEDGE_SBX_IT_DUP";

#[test]
fn env_pass_rejects_loader_variables_and_bad_names() {
    for extra in [
        &["--env-pass", "LD_PRELOAD"][..],
        &["--env-pass", "GLIBC_TUNABLES"][..],
        &["--env-pass", "GCONV_PATH"][..],
        &["--env-pass", "TZDIR"][..],
        &["--env-pass", DUP_VAR, "--env-pass", DUP_VAR][..],
        &["--env-pass", "A=B"][..],
    ] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
}

#[test]
fn env_pass_of_unset_variable_is_args_error() {
    let mut args = vec!["run", "--env-pass", UNSET_VAR];
    args.extend_from_slice(&TAIL);
    let out = std::process::Command::new(BIN)
        .args(&args)
        .env_remove(UNSET_VAR)
        .output()
        .expect("启动 stabledge-sandbox 失败");
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}

#[test]
fn shm_dir_option_errors_are_args_errors() {
    for extra in [
        &["--shm-dir", "shm"][..],
        &["--shm-dir", "/dev/shm"][..],
        &["--shm-dir", "/var/a", "--shm-dir", "/var/b"][..],
        &["--rx", "/usr", "--shm-dir", "/usr/shm"][..],
    ] {
        assert_failure(&run_with(extra), 125, "SBX_ARGS_INVALID");
    }
    // inner 不认这个选项。
    let out = run_raw(&["inner", "--shm-dir", "/var/a", "--net", "deny", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARG_UNKNOWN");
}

/// 目录不能用时在找 bwrap 之前就失败，所以这条用例和别的参数用例一样不需要 user namespace。
/// 三种情形不管临时目录在磁盘上还是在 tmpfs 上，结论都是同一个错误码。
#[test]
fn unusable_shm_dir_is_its_own_error() {
    let tmp = TempDir::new("shm-dir");
    let missing = tmp.path().join("missing");
    let file = tmp.path().join("file");
    std::fs::write(&file, b"x").expect("写测试文件");
    let used = tmp.subdir("used");
    std::fs::write(used.join("sem.leftover"), b"x").expect("写测试文件");

    for dir in [&missing, &file, &used] {
        let dir = dir.to_str().expect("测试路径应是 UTF-8");
        let out = run_with(&["--shm-dir", dir]);
        assert_failure(&out, 125, "SBX_SHM_DIR_INVALID");
        assert!(stderr_text(&out).contains(dir), "说明里应带上路径");
    }
}

#[test]
fn shared_option_errors_apply_to_run() {
    let out = run_raw(&["run", "--cwd", "/tmp", "--", TRUE]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
    assert_failure(&run_with(&["--rlimit-as", "0"]), 125, "SBX_ARGS_INVALID");
    let out = run_raw(&["run", "--net", "deny", "--cwd", "/tmp"]);
    assert_failure(&out, 125, "SBX_ARGS_INVALID");
}
