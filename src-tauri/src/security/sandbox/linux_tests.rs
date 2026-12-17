use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{CallFixture, FakeLauncher, FILE_RUN_PID, PROBE_USABLE};
use super::super::{LeaseUnavailable, NetworkPolicy, SandboxError};
use super::{execute_with, LAUNCHER_PATH, SHM_DIR_NAME};

const RUN_OK: &str = "exit 0";
/// 超时用例：策略给 1 秒，假启动器睡 300 秒；整个调用必须远早于它自己结束。
const SHORT_TIMEOUT_SECS: u64 = 1;
const TIMEOUT_TEST_DEADLINE: Duration = Duration::from_secs(30);
const SMALL_OUTPUT_LIMIT: usize = 64;

fn option_value<'a>(args: &'a [String], option: &str) -> Vec<&'a str> {
    args.windows(2)
        .filter(|pair| pair[0] == option)
        .map(|pair| pair[1].as_str())
        .collect()
}

#[test]
fn launcher_path_is_the_packaged_location() {
    #[cfg(not(feature = "me"))]
    assert_eq!(LAUNCHER_PATH, "/usr/bin/stabledge-sandbox");
    #[cfg(feature = "me")]
    assert_eq!(LAUNCHER_PATH, "/usr/bin/stabledge-me-sandbox");
}

#[tokio::test]
async fn returns_what_the_target_printed_and_its_exit_code() {
    let launcher = FakeLauncher::new(PROBE_USABLE, "echo out-text; echo err-text >&2; exit 3");
    let call = CallFixture::new();
    let output = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("调用成功");
    assert_eq!(output.stdout, "out-text\n");
    assert_eq!(output.stderr, "err-text\n");
    assert_eq!(output.exit_code, 3);
    assert!(!output.truncated);
}

#[tokio::test]
async fn passes_policy_to_the_launcher() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let call = CallFixture::new();
    execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("调用成功");

    let args = launcher.run_args().expect("run 被调用");
    let text = |path: &Path| path.to_string_lossy().into_owned();
    assert_eq!(args[0], "run");
    assert_eq!(option_value(&args, "--net"), ["deny"]);
    assert_eq!(
        option_value(&args, "--cwd"),
        [text(&call.policy.writable_roots[0])]
    );
    assert!(option_value(&args, "--ro").contains(&text(&call.policy.readonly_roots[0]).as_str()));
    assert!(option_value(&args, "--rx").contains(&"/usr"));
    let writable = option_value(&args, "--rw");
    assert!(writable.contains(&text(&call.policy.writable_roots[0]).as_str()));
    assert!(writable.contains(&text(&call.policy.temp_root).as_str()));

    let shm_dir = call.policy.temp_root.join(SHM_DIR_NAME);
    assert_eq!(option_value(&args, "--shm-dir"), [text(&shm_dir)]);
    assert!(shm_dir.is_dir(), "shm 目录在启动之前建好");
    let is_empty = fs::read_dir(&shm_dir)
        .expect("read shm dir")
        .next()
        .is_none();
    assert!(is_empty, "启动器要求它是空目录");

    let separator = args.iter().position(|arg| arg == "--").expect("分隔符");
    let program = text(&call.command().program);
    assert_eq!(
        args[separator + 1..],
        [program.as_str(), "first", "second arg"]
    );
}

#[tokio::test]
async fn launcher_sees_only_the_command_environment() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let call = CallFixture::new();
    execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("调用成功");

    let env = launcher.run_env();
    assert!(env
        .iter()
        .any(|line| line == "SBX_TEST_VISIBLE=visible-value"));
    // 测试进程自己一定有 PATH；启动器看不到它，说明宿主的环境没有漏过去。
    assert!(std::env::var_os("PATH").is_some());
    assert!(!env.iter().any(|line| line.starts_with("PATH=")));
    let args = launcher.run_args().expect("run 被调用");
    assert_eq!(option_value(&args, "--env-pass"), ["SBX_TEST_VISIBLE"]);
}

#[tokio::test]
async fn missing_launcher_is_unavailable() {
    let call = CallFixture::new();
    let result = execute_with(
        Path::new("/nonexistent/stabledge-sandbox"),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}

/// 带代理的策略照常执行，给启动器的是不隔离网络（`linux_args.rs` 文件头「网络」）。
#[tokio::test]
async fn proxy_policy_runs_with_the_host_network() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let mut call = CallFixture::new();
    call.policy.network = NetworkPolicy::HttpsProxyAllowlist {
        proxy_port: 8080,
        proxy_token: "token".to_owned(),
        on_lease_unavailable: LeaseUnavailable::Fail,
    };
    let output = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("调用成功");
    assert_eq!(output.exit_code, 0);
    let args = launcher.run_args().expect("run 被调用");
    assert_eq!(option_value(&args, "--net"), ["host"]);
}

#[tokio::test]
async fn failed_probe_means_nothing_runs() {
    let launcher = FakeLauncher::new(
        "echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1",
        "echo should-not-run; exit 0",
    );
    let call = CallFixture::new();
    let result = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
    assert!(launcher.run_args().is_none(), "探测不过就不得启动目标程序");
    assert!(!call.policy.temp_root.join(SHM_DIR_NAME).exists());
}

#[tokio::test]
async fn timeout_ends_the_launcher_process() {
    let run = format!("echo $$ > \"$dir/{FILE_RUN_PID}\"; exec sleep 300");
    let launcher = FakeLauncher::new(PROBE_USABLE, &run);
    let mut call = CallFixture::new();
    call.policy.timeout_secs = SHORT_TIMEOUT_SECS;
    let started = Instant::now();
    let result = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await;
    assert!(matches!(result, Err(SandboxError::Timeout)));
    assert!(started.elapsed() < TIMEOUT_TEST_DEADLINE);

    let pid = fs::read_to_string(launcher.record_path(FILE_RUN_PID)).expect("pid recorded");
    let proc_entry = Path::new("/proc").join(pid.trim());
    assert!(!proc_entry.exists(), "超时返回时启动器进程已结束并回收");
}

#[tokio::test]
async fn successful_runs_probe_only_once() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let gate = ProbeGate::new();
    for _ in 0..2 {
        let call = CallFixture::new();
        execute_with(&launcher.path(), &gate, call.command(), &call.policy)
            .await
            .expect("调用成功");
    }
    assert_eq!(launcher.probe_count(), 1);
}

#[tokio::test]
async fn long_output_is_truncated_and_flagged() {
    // 输出远超上限：管道必须被读空，目标程序才不会卡在写上。
    let run = "i=0; while [ $i -lt 4000 ]; do echo 0123456789abcdef; i=$((i+1)); done; exit 0";
    let launcher = FakeLauncher::new(PROBE_USABLE, run);
    let mut call = CallFixture::new();
    call.policy.max_output_bytes = SMALL_OUTPUT_LIMIT;
    let output = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await
    .expect("调用成功");
    assert!(output.truncated);
    assert!(output.stdout.ends_with("[output truncated]"));
    assert!(output.stdout.starts_with("0123456789abcdef\n"));
    assert_eq!(output.exit_code, 0);
}

#[tokio::test]
async fn existing_shm_dir_is_a_setup_error() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let call = CallFixture::new();
    fs::create_dir(call.policy.temp_root.join(SHM_DIR_NAME)).expect("pre-create");
    let result = execute_with(
        &launcher.path(),
        &ProbeGate::new(),
        call.command(),
        &call.policy,
    )
    .await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert!(launcher.run_args().is_none());
}
