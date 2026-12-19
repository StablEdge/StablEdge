//! 启动器自己失败、启动器和宿主对不上时怎么算：认报错行、要不要重新探测、要不要重试。

use std::fs;

use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{CallFixture, FakeLauncher, PROBE_USABLE};
use super::super::SandboxError;
use super::{execute_with, launcher_failure, LauncherFailure, SHM_DIR_NAME};

const RUN_OK: &str = "exit 0";

#[tokio::test]
async fn launcher_failure_is_a_setup_error_and_forces_a_new_probe() {
    let launcher = FakeLauncher::new(
        PROBE_USABLE,
        "echo 'stabledge-sandbox: SBX_SHM_DIR_INVALID: not usable' >&2; exit 125",
    );
    let gate = ProbeGate::new();
    for expected_probes in 1..=2 {
        let call = CallFixture::new();
        let result = execute_with(&launcher.path(), &gate, call.command(), &call.policy).await;
        assert!(matches!(result, Err(SandboxError::Setup)));
        assert_eq!(launcher.probe_count(), expected_probes);
    }
}

#[tokio::test]
async fn exit_125_from_the_target_is_an_ordinary_result() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "echo 'tool: bad input' >&2; exit 125");
    let call = CallFixture::new();
    let output = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("目标程序自己退 125 不算启动器失败");
    assert_eq!(output.exit_code, 125);
    assert_eq!(output.stderr, "tool: bad input\n");
}

#[tokio::test]
async fn bwrap_error_keeps_the_result_and_forces_a_new_probe() {
    let launcher = FakeLauncher::new(
        PROBE_USABLE,
        "echo 'bwrap: setting up uid map: Permission denied' >&2; exit 1",
    );
    let gate = ProbeGate::new();
    for expected_probes in 1..=2 {
        let call = CallFixture::new();
        let output = execute_with(&launcher.path(), &gate, call.command(), &call.policy)
            .await
            .expect("结果照常交回");
        assert_eq!(output.exit_code, 1);
        assert_eq!(launcher.probe_count(), expected_probes);
    }
}

/// 启动器比宿主旧（不报契约代数）：自检说可用也不算数，一次都不拿它执行，不靠逐次失败来发现。
#[tokio::test]
async fn launcher_older_than_the_host_is_never_run() {
    let launcher = FakeLauncher::new("echo usable=yes; exit 0", RUN_OK);
    let gate = ProbeGate::new();
    for _ in 0..2 {
        let call = CallFixture::new();
        let result = execute_with(&launcher.path(), &gate, call.command(), &call.policy).await;
        assert!(matches!(result, Err(SandboxError::Unavailable)));
        // 没执行，所以也没有为这次调用建 /dev/shm 的目录。
        assert!(!call.policy.temp_root.join(SHM_DIR_NAME).exists());
    }
    assert!(launcher.run_args().is_none());
}

/// 启动器不认宿主带的选项：和别的启动器自身失败一样报失败、下次重新探测，不换参数重试。
#[tokio::test]
async fn unknown_option_from_the_launcher_is_a_setup_error_without_retry() {
    let run = "echo x >> \"$dir/run.count\"; \
               echo 'stabledge-sandbox: SBX_ARG_UNKNOWN: --shm-dir' >&2; exit 125";
    let launcher = FakeLauncher::new(PROBE_USABLE, run);
    let gate = ProbeGate::new();
    let call = CallFixture::new();
    let result = execute_with(&launcher.path(), &gate, call.command(), &call.policy).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    let runs = fs::read_to_string(launcher.record_path("run.count")).expect("run recorded");
    assert_eq!(runs.lines().count(), 1, "只调一次，不去掉选项再试");
    assert_eq!(launcher.probe_count(), 1);
}

#[test]
fn launcher_failure_line_needs_both_exit_code_and_prefix() {
    let line = "stabledge-sandbox: SBX_BWRAP_MISSING: bubblewrap not found\n";
    let failure = launcher_failure(125, line).expect("启动器的报错行");
    assert_eq!(failure.code, "SBX_BWRAP_MISSING");
    assert_eq!(failure.detail, "bubblewrap not found");
    assert_eq!(launcher_failure(1, line), None);
    assert_eq!(launcher_failure(125, "something else\n"), None);
    assert_eq!(launcher_failure(125, ""), None);
}

#[test]
fn launcher_failure_takes_only_the_first_line() {
    let stderr = "stabledge-sandbox: SBX_ARG_UNKNOWN: --future-flag\ntool: later output\n";
    let expected = LauncherFailure {
        code: "SBX_ARG_UNKNOWN",
        detail: "--future-flag",
    };
    assert_eq!(launcher_failure(125, stderr), Some(expected));
    // 没有说明的报错行：码照认，说明是空串。
    let bare = launcher_failure(125, "stabledge-sandbox: SBX_X\n").expect("报错行");
    assert_eq!((bare.code, bare.detail), ("SBX_X", ""));
}

#[test]
fn unknown_option_is_logged_only_when_it_looks_like_an_option_name() {
    fn named(detail: &str) -> LauncherFailure<'_> {
        LauncherFailure {
            code: "SBX_ARG_UNKNOWN",
            detail,
        }
    }
    assert_eq!(named("--shm-dir").unknown_option(), Some("--shm-dir"));
    assert_eq!(named("--x2-y").unknown_option(), Some("--x2-y"));
    // 报错行可以伪造：写法不像选项名的，原文不进日志。
    let too_long = format!("--{}", "a".repeat(31));
    for forged in [
        "",
        "--",
        "-x",
        "shm-dir",
        "--Shm-Dir",
        "--shm dir",
        "--shm-dir=/home/someone/secret",
        "/home/someone/secret",
        "--shm-dir\u{1b}[31m",
        too_long.as_str(),
    ] {
        assert_eq!(
            named(forged).unknown_option(),
            Some("UNRECOGNIZED"),
            "{forged:?}"
        );
    }
    let longest = format!("--{}", "a".repeat(30));
    assert_eq!(named(&longest).unknown_option(), Some(longest.as_str()));
}

#[test]
fn other_codes_carry_no_unknown_option() {
    let failure = LauncherFailure {
        code: "SBX_SHM_DIR_INVALID",
        detail: "--shm-dir",
    };
    assert_eq!(failure.unknown_option(), None);
}
