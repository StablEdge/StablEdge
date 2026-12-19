//! 超时后的活性判定需要真进程：用系统/内置 Node 起一个不设沙箱的 Worker。

use super::*;
use std::path::Path;

const SHORT_TIMEOUT_MS: u64 = 300;
const STARTUP_TIMEOUT_MS: u64 = 60_000;

fn node_available() -> bool {
    let bundled =
        crate::runtime_bin::node_exe(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"));
    bundled.exists()
        || std::env::var_os("PATH").is_some_and(|path| {
            std::env::split_paths(&path)
                .any(|dir| dir.join("node.exe").exists() || dir.join("node").exists())
        })
}

async fn spawn_plain_node(script: &str) -> (tempfile::TempDir, WorkerProcess) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("main.mjs"), script).unwrap();
    let process = spawn_off_runtime(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
        dir.path(),
        None,
        "node",
        "main.mjs",
        WorkerExecutionPolicy::Unrestricted,
        "liveness-test",
        256,
        25,
    )
    .await
    .expect("spawn plain node worker");
    (dir, process)
}

async fn wait_exited(process: &mut WorkerProcess) -> bool {
    for _ in 0..40 {
        if process.has_exited().unwrap() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    false
}

/// 只是慢（不回 invoke 但回 health）的 Worker：维持 TIMEOUT，进程保留。
#[tokio::test]
async fn slow_worker_keeps_timeout_and_survives() {
    if !node_available() {
        eprintln!("skipping: no node runtime");
        return;
    }
    let (_dir, mut process) = spawn_plain_node(
        r#"process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.method === "worker.health") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { status: "ready" } }) + "\n");
    }
  }
});
"#,
    )
    .await;
    // 等 Node 起好再计时，冷启动不算进活性探测（否则全量并发下「慢」会被判成「冻死」）。
    let ready = request(
        &mut process,
        METHOD_HEALTH,
        json!({}),
        STARTUP_TIMEOUT_MS,
        None,
    );
    ready
        .await
        .expect("slow worker answers health once started");
    let timed_out = request(
        &mut process,
        "worker.invoke",
        json!({}),
        SHORT_TIMEOUT_MS,
        None,
    )
    .await;
    assert_eq!(timed_out, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
    let settled = invoke_response(&mut process, timed_out).await;
    assert_eq!(settled, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
    assert!(
        !process.has_exited().unwrap(),
        "slow worker must be kept alive"
    );
    process.terminate().await;
}

/// 主线程冻死（收到任何输入就死循环）的 Worker：升级为 UNRESPONSIVE 并终止进程。
#[tokio::test]
async fn frozen_worker_is_terminated_as_unresponsive() {
    if !node_available() {
        eprintln!("skipping: no node runtime");
        return;
    }
    let (_dir, mut process) =
        spawn_plain_node(r#"process.stdin.on("data", () => { for (;;) {} });"#).await;
    let timed_out = request(
        &mut process,
        "worker.invoke",
        json!({}),
        SHORT_TIMEOUT_MS,
        None,
    )
    .await;
    assert_eq!(timed_out, Err(PLUGIN_WORKER_TIMEOUT.to_owned()));
    let settled = invoke_response(&mut process, timed_out).await;
    assert_eq!(settled, Err(PLUGIN_WORKER_UNRESPONSIVE.to_owned()));
    assert!(
        wait_exited(&mut process).await,
        "frozen worker must be terminated"
    );
}
