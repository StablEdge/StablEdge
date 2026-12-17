//! Linux 上插件 Worker 只经沙箱启动器启动：启动器不在、沙箱探测没过、目录不合要求、解释器
//! 给得不对时拒绝，入口程序一次也不能被执行。
//!
//! 这里只放「拒绝」的用例，配的是假启动器（见 `process/linux_test_support.rs`）。起得来的
//! 用例在 `process/linux_spawn_tests.rs`，配真启动器的在 `process/linux_e2e_tests.rs`。
//!
//! 不得加「不经沙箱直接启动」的用例或分支：那等于给要求沙箱的 Worker 开了一条裸进程的路。

use std::fs;
use std::io;
use std::path::PathBuf;

use super::super::{spawn, spawn_worker};
use super::test_support::{
    start, MarkingEntry, MarkingRuntime, ScriptPackage, HANDSHAKE_TOKEN, INSTANCE_ID, MEMORY_MB,
    RUN_ECHO,
};
use crate::security::sandbox::linux_test_support::{FakeLauncher, PROBE_USABLE};
use crate::security::sandbox::linux_worker;

const PLUGIN_ID: &str = "com.example.linux-worker";
const CPU_PERCENT: u32 = 50;
const PROBE_UNUSABLE: &str =
    "echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1";
const MISSING_LAUNCHER: &str = "/nonexistent/stabledge-sandbox";
const SANDBOX_UNAVAILABLE: &str = "SANDBOX_UNAVAILABLE";
const SANDBOX_SETUP_FAILED: &str = "SANDBOX_SETUP_FAILED";

fn refusal<T>(result: io::Result<T>) -> String {
    let Err(error) = result else {
        panic!("本应拒绝启动");
    };
    error.to_string()
}

/// 走正式入口（包里的启动器 `/usr/bin/stabledge-sandbox`）。这台机器没装启动器时必须拒绝；
/// 装了的话结果取决于这台机器的沙箱能不能用，这里不验，交给端到端用例。
#[test]
fn without_the_packaged_launcher_the_public_entry_refuses_and_nothing_runs() {
    if linux_worker::packaged_launcher_present() {
        eprintln!("这台机器装了沙箱启动器，本用例只验没装时的拒绝，跳过");
        return;
    }
    let entry = MarkingEntry::new();
    let result = spawn_worker(
        &entry.path(),
        None,
        PLUGIN_ID,
        None,
        INSTANCE_ID,
        HANDSHAKE_TOKEN,
        MEMORY_MB,
        CPU_PERCENT,
    );
    assert_eq!(refusal(result), SANDBOX_UNAVAILABLE);
    assert!(!entry.was_run());

    // 带解释器的入口同样：把会留标记的程序当作解释器传进去，它也不得被执行。
    let runtime = MarkingRuntime::new();
    let package = ScriptPackage::new();
    let data_dir = tempfile::tempdir().expect("tempdir");
    let result = spawn(
        &package.script(),
        Some(&runtime.executable()),
        PLUGIN_ID,
        Some(data_dir.path()),
        INSTANCE_ID,
        HANDSHAKE_TOKEN,
        MEMORY_MB,
        CPU_PERCENT,
    );
    assert_eq!(refusal(result), SANDBOX_UNAVAILABLE);
    assert!(!runtime.was_run());
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_launcher_refuses_and_the_entry_never_runs() {
    let entry = MarkingEntry::new();
    let result = start(PathBuf::from(MISSING_LAUNCHER), entry.path(), None, None).await;
    assert_eq!(refusal(result), SANDBOX_UNAVAILABLE);
    assert!(!entry.was_run());
}

#[tokio::test(flavor = "multi_thread")]
async fn unusable_sandbox_refuses_and_the_entry_never_runs() {
    let launcher = FakeLauncher::new(PROBE_UNUSABLE, RUN_ECHO);
    let entry = MarkingEntry::new();
    let result = start(launcher.path(), entry.path(), None, None).await;
    assert_eq!(refusal(result), SANDBOX_UNAVAILABLE);
    assert_eq!(launcher.probe_count(), 1);
    assert!(launcher.run_args().is_none(), "探测没过就不调 run");
    assert!(!entry.was_run());
}

#[tokio::test(flavor = "multi_thread")]
async fn data_directory_inside_the_package_is_refused() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let entry = MarkingEntry::new();
    let data_dir = entry.root().join("data");
    fs::create_dir(&data_dir).expect("create data dir");
    let result = start(launcher.path(), entry.path(), None, Some(data_dir)).await;
    // 给插件一侧的只有统一的错误码，不带是哪个目录（那只进本机日志）。
    assert_eq!(refusal(result), SANDBOX_SETUP_FAILED);
    assert!(launcher.run_args().is_none());
    assert!(!entry.was_run());
}

#[tokio::test(flavor = "multi_thread")]
async fn runtime_given_by_bare_name_is_refused() {
    // 开发构建里内置解释器不在时，调用方会退回只有名字的 `python`。
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let package = ScriptPackage::new();
    let runtime = Some(PathBuf::from("python"));
    let result = start(launcher.path(), package.script(), runtime, None).await;
    assert!(result.is_err());
    assert_eq!(launcher.probe_count(), 0);
    assert!(launcher.run_args().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_runtime_for_a_script_entry_is_refused() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let package = ScriptPackage::new();
    let result = start(launcher.path(), package.script(), None, None).await;
    assert!(result.is_err());
    assert!(launcher.run_args().is_none());
}
