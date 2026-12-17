//! Linux 上长驻 Worker 的内存上限：清单值加上运行时自己占的那一截。
//!
//! 前一半直接算；后一半经假启动器看它真的收到了什么（假启动器只记参数，不执行入口）。入口本身
//! 是可执行文件时原样用清单值，那一条在 `linux_spawn_tests.rs` 里（`--rlimit-data` 等于 256 MB）。

use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::super::super::executable_and_args;
use super::super::test_support::{start, MarkingRuntime, ScriptPackage, MEMORY_MB, RUN_ECHO};
use super::{memory_limit_bytes, NODE_RUNTIME_OVERHEAD_MB, PYTHON_RUNTIME_OVERHEAD_MB};
use crate::global_worker::manager::runtime_from_entrypoint;
use crate::security::sandbox::linux_test_support::{FakeLauncher, PROBE_USABLE};

const BYTES_PER_MB: u64 = 1024 * 1024;
/// 清单里常见的小档。
const STATED_MB: u32 = 64;
const PACKAGE: &str = "/opt/plugin/payload/worker";
const RUNTIME: &str = "/opt/runtime/bin/interpreter";
const NODE_ENTRY: &str = "main.mjs";
/// 现在认的三种脚本、常见的别的脚本和程序扩展名、没有扩展名的。宿主认运行时的规则是按扩展名
/// 写的，列不出「全部」；下面两条一致性用例只能钉住这张单子上的。`runtime_from_entrypoint`
/// （`global_worker/manager/spawn.rs`）或 `executable_and_args`（`plugin/process.rs`）新认一种扩展名时，
/// 要把它加进这张单子。
const ENTRY_NAMES: &[&str] = &[
    "main.py",
    "main.js",
    "main.mjs",
    "main.cjs",
    "main.ts",
    "main.mts",
    "main.tsx",
    "main.pyw",
    "main.sh",
    "main.rb",
    "main.pl",
    "main.php",
    "main.lua",
    "main.jar",
    "main.wasm",
    "main.PY",
    "worker",
    "worker.bin",
    "worker.exe",
];

fn limit_for(name: &str, stated_mb: u32) -> u64 {
    memory_limit_bytes(&Path::new(PACKAGE).join(name), stated_mb)
}

fn megabytes(value: u32) -> u64 {
    u64::from(value) * BYTES_PER_MB
}

#[test]
fn node_entry_gets_the_stated_value_plus_the_node_overhead() {
    for name in ["main.mjs", "main.js"] {
        assert_eq!(
            limit_for(name, STATED_MB),
            megabytes(STATED_MB + NODE_RUNTIME_OVERHEAD_MB),
            "{name}"
        );
    }
}

#[test]
fn python_entry_gets_the_stated_value_plus_the_python_overhead() {
    assert_eq!(
        limit_for("main.py", STATED_MB),
        megabytes(STATED_MB + PYTHON_RUNTIME_OVERHEAD_MB)
    );
}

#[test]
fn executable_entry_gets_exactly_the_stated_value() {
    for name in ["worker", "worker.bin", "main.ts", "main.PY"] {
        assert_eq!(limit_for(name, STATED_MB), megabytes(STATED_MB), "{name}");
    }
}

#[test]
fn the_largest_stated_value_does_not_wrap() {
    let expected = (u64::from(u32::MAX) + u64::from(NODE_RUNTIME_OVERHEAD_MB)) * BYTES_PER_MB;
    assert_eq!(limit_for(NODE_ENTRY, u32::MAX), expected);
}

/// 加不加余量和「是不是经解释器启动」是同一条扩展名规则：`process.rs` 那边多认一种脚本而这里没跟上
/// 的话，新的那种会悄悄拿到 0，这条会红。
#[test]
fn an_entry_is_padded_exactly_when_it_runs_under_a_runtime() {
    let runtime = Path::new(RUNTIME);
    for name in ENTRY_NAMES {
        let entry = Path::new(PACKAGE).join(name);
        let (program, _) = executable_and_args(&entry, Some(runtime)).expect("arguments");
        let under_runtime = program != entry;
        let padded = limit_for(name, STATED_MB) > megabytes(STATED_MB);
        assert_eq!(padded, under_runtime, "{name}");
    }
}

/// 宿主另有一处按入口认运行时（`runtime_from_entrypoint`，返回的是名字）。它认得出的每一种，这里都
/// 要有明确的一项；多认一种而这里没表态，这条会红，不让新的那种悄悄拿到 0。
#[test]
fn every_runtime_the_host_recognises_has_a_stated_overhead() {
    for name in ENTRY_NAMES {
        // 认不出的入口宿主本来就不启动，没有余量可言。
        let Ok(runtime) = runtime_from_entrypoint(name) else {
            continue;
        };
        let stated_overhead_mb = match runtime {
            "node" => NODE_RUNTIME_OVERHEAD_MB,
            "python" => PYTHON_RUNTIME_OVERHEAD_MB,
            "executable" => 0,
            other => panic!("运行时 {other}（入口 {name}）在 linux_memory.rs 里没有表态"),
        };
        assert_eq!(
            limit_for(name, STATED_MB),
            megabytes(STATED_MB + stated_overhead_mb),
            "{name}"
        );
    }
}

/// 经假启动器启动，等它回话（它记完参数才开始回话），返回它收到的 `--rlimit-data`。
async fn limit_seen_by_launcher(entry: PathBuf, runtime: &MarkingRuntime) -> Vec<String> {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let mut child = start(launcher.path(), entry, Some(runtime.executable()), None)
        .await
        .expect("spawn");
    let mut stdin = child.stdin.take().expect("stdin is a pipe");
    let stdout = child.stdout.take().expect("stdout is a pipe");
    stdin.write_all(b"ping\n").await.expect("write");
    stdin.flush().await.expect("flush");
    let mut reply = String::new();
    BufReader::new(stdout)
        .read_line(&mut reply)
        .await
        .expect("read");
    assert_eq!(reply, "ping\n");

    let args = launcher.run_args().expect("run 被调用");
    child.terminate().await;
    assert!(!runtime.was_run(), "宿主不得绕过启动器执行解释器");
    args.windows(2)
        .filter(|pair| pair[0] == "--rlimit-data")
        .map(|pair| pair[1].clone())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn python_worker_is_started_with_the_padded_limit() {
    let runtime = MarkingRuntime::new();
    let package = ScriptPackage::new();
    let expected = megabytes(MEMORY_MB + PYTHON_RUNTIME_OVERHEAD_MB).to_string();
    assert_eq!(
        limit_seen_by_launcher(package.script(), &runtime).await,
        [expected]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn node_worker_is_started_with_the_padded_limit() {
    let runtime = MarkingRuntime::new();
    let package: TempDir = tempfile::tempdir().expect("tempdir");
    let entry = package.path().join(NODE_ENTRY);
    fs::write(&entry, "").expect("write script");
    let expected = megabytes(MEMORY_MB + NODE_RUNTIME_OVERHEAD_MB).to_string();
    assert_eq!(limit_seen_by_launcher(entry, &runtime).await, [expected]);
}
