//! Linux 上要求沙箱的全局 Worker（策略不是 `Unrestricted`）只经沙箱启动器启动。启动器不在时
//! 必须拒绝，并且不得落到 `spawn.rs` 下半段「不设沙箱直接启动」的那条路上。
//!
//! 这里走的是正式入口，用的是包里的启动器 `/usr/bin/stabledge-sandbox`：这台机器没装它时才能
//! 断言「拒绝」；装了的话结果取决于这台机器的沙箱能不能用，这里不验。经启动器启动之后的行为
//! （参数、管道、结束）由 `plugin/process/linux_spawn_tests.rs` 配假启动器验。
//!
//! 最后一条是例外：全局 Worker 和插件 Worker 走同一个启动函数，清单里的内存值同样要加上运行时自己占的
//! 那一截（`plugin/process/linux_memory.rs`）。它从这里的正式入口走，只把启动器换成假的，看假启动器
//! 收到的 `--rlimit-data`。

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt};

use super::spawn;
use crate::plugin::process::linux::test_support::{
    memory_limit_bytes, with_launcher, MarkingEntry, RUN_ECHO,
};
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::security::sandbox::linux_test_support::{FakeLauncher, PROBE_USABLE};
use crate::security::sandbox::linux_worker::packaged_launcher_present;

const RUNTIME_EXECUTABLE: &str = "executable";
const RUNTIME_NODE: &str = "node";
const NODE_ENTRY: &str = "main.mjs";
const RUNTIME_MODE: u32 = 0o755;
const OPT_RLIMIT_DATA: &str = "--rlimit-data";
const BYTES_PER_MB: u64 = 1024 * 1024;
const SANDBOX_ID: &str = "com.example.linux-refusal";
const MEMORY_MB: u32 = 256;
const CPU_PERCENT: u32 = 50;
/// 入口是可执行文件时用不到资源目录。
const UNUSED_RESOURCE_DIR: &str = "/nonexistent";
const SANDBOX_UNAVAILABLE: &str = "SANDBOX_UNAVAILABLE";

fn assert_refused(policy: WorkerExecutionPolicy) {
    if packaged_launcher_present() {
        eprintln!("这台机器装了沙箱启动器，本用例只验没装时的拒绝，跳过");
        return;
    }
    let entry = MarkingEntry::new();
    let result = spawn(
        Path::new(UNUSED_RESOURCE_DIR),
        &entry.root(),
        None,
        RUNTIME_EXECUTABLE,
        MarkingEntry::NAME,
        policy,
        SANDBOX_ID,
        MEMORY_MB,
        CPU_PERCENT,
    );
    let Err(error) = result else {
        panic!("没有沙箱启动器时不得启动要求沙箱的 Worker");
    };
    assert_eq!(error, SANDBOX_UNAVAILABLE);
    assert!(!entry.was_run());
}

#[test]
fn sandbox_policy_worker_is_refused_without_the_launcher_and_never_runs() {
    assert_refused(WorkerExecutionPolicy::Sandbox);
}

#[test]
fn trusted_policy_worker_is_refused_without_the_launcher_and_never_runs() {
    assert_refused(WorkerExecutionPolicy::Trusted);
}

/// 清单写 Node 的全局 Worker：启动器收到的内存上限是清单值加 Node 那一截，不是清单值本身。
#[tokio::test(flavor = "multi_thread")]
async fn sandboxed_node_worker_is_started_with_the_padded_memory_limit() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    // 内置 Node 的替身：只要那个位置上有文件，假启动器不执行它。
    let resources = tempfile::tempdir().expect("tempdir");
    let node = crate::runtime_bin::node_exe(resources.path());
    fs::create_dir_all(node.parent().expect("node has a directory")).expect("create runtime dir");
    fs::write(&node, "#!/bin/sh\n").expect("write node");
    fs::set_permissions(&node, fs::Permissions::from_mode(RUNTIME_MODE)).expect("chmod");
    let package = tempfile::tempdir().expect("tempdir");
    fs::write(package.path().join(NODE_ENTRY), "").expect("write entry");

    let expected = memory_limit_bytes(Path::new(NODE_ENTRY), MEMORY_MB);
    assert!(
        expected > u64::from(MEMORY_MB) * BYTES_PER_MB,
        "Node 入口应当有余量，否则这条用例分不出加没加"
    );

    let launcher_path = launcher.path();
    let resource_dir = resources.path().to_path_buf();
    let root = package.path().to_path_buf();
    // 照正式调用方的样子在阻塞线程上起；假启动器按线程指定，所以包在闭包里。
    let mut worker = tokio::task::spawn_blocking(move || {
        with_launcher(launcher_path, || {
            spawn(
                &resource_dir,
                &root,
                None,
                RUNTIME_NODE,
                NODE_ENTRY,
                WorkerExecutionPolicy::Sandbox,
                SANDBOX_ID,
                MEMORY_MB,
                CPU_PERCENT,
            )
        })
    })
    .await
    .expect("spawn task")
    .expect("spawn");

    // 假启动器记完参数才开始回话，所以等到一句回话再去读它记下的参数。
    worker.stdin.write_all(b"ping\n").await.expect("write");
    worker.stdin.flush().await.expect("flush");
    let mut reply = String::new();
    worker.stdout.read_line(&mut reply).await.expect("read");
    assert_eq!(reply, "ping\n");
    let args = launcher.run_args().expect("run 被调用");
    worker.terminate().await;

    let limits: Vec<&str> = args
        .windows(2)
        .filter(|pair| pair[0] == OPT_RLIMIT_DATA)
        .map(|pair| pair[1].as_str())
        .collect();
    assert_eq!(limits, [expected.to_string()]);
}
