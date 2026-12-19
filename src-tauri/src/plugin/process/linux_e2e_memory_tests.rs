//! 配真启动器和真 Node 的端到端用例，`#[ignore]`：清单里写小档内存的 Node Worker，经宿主的启动代码
//! 起来之后做得了异步读文件和 worker 线程，还占得到清单写的那么多（`linux_memory.rs` 加的那一截
//! 就是为了这个）。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<启动器> STABLEDGE_SBX_E2E_NODE=<Node 安装目录下的 bin/node>
//! cargo test --lib plugin::process::linux::e2e_memory_tests -- --ignored`
//!
//! Node 不是系统自带的，路径由环境变量给（和启动器同一个做法）；量的那一次用的是自带的 Node
//! v22.23.0。不加余量时这条用例在第一步就会失败：上限 64 MB 下一做异步读写进程直接死。
//!
//! 入口是下面内嵌的小脚本，不是验收样本插件的包本体；`threads` 那一步和样本 `main.mjs` 的
//! `check.threads` 是同一个做法（8 个并发异步读加 1 个 worker 线程）。样本包本体经安装流程的那一遍
//! 在真包实测里做。

use std::path::Path;

use super::e2e_tests::{start_with_memory, Package};
use super::memory::NODE_RUNTIME_OVERHEAD_MB;

/// Node 可执行文件的绝对路径（在它的安装目录的 `bin` 下面）。
const E2E_NODE_ENV: &str = "STABLEDGE_SBX_E2E_NODE";
/// 清单里允许写的最小内存档。
const SMALL_MANIFEST_MB: u32 = 64;
const BYTES_PER_MB: u64 = 1024 * 1024;
/// 每读到一行做一件事、回一行：
/// - `threads`：同时发起 8 个异步读文件（比线程池默认的 4 个多，保证线程池起满），再起一个 worker
///   线程算平方；
/// - `hold <N>`：一兆一兆地占内存并写满，占到 N 兆，回占到了多少和进程自己看到的数据段上限。
const WORKER: &str = r#"
import fs from "node:fs";
import readline from "node:readline";
import { Worker } from "node:worker_threads";

const SELF = process.argv[1];
const PARALLEL_READS = 8;
const BYTES_PER_MB = 1024 * 1024;
const THREAD_SOURCE = `
  const { parentPort, workerData } = require("node:worker_threads");
  parentPort.postMessage(workerData.map((value) => value * value));
`;
const held = [];

function squares(values) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(THREAD_SOURCE, { eval: true, workerData: values });
    worker.once("message", resolve);
    worker.once("error", reject);
  });
}

function dataLimit() {
  const line = fs
    .readFileSync("/proc/self/limits", "utf8")
    .split("\n")
    .find((text) => text.startsWith("Max data size"));
  return line ? line.trim().split(/\s+/)[3] : "unknown";
}

async function threads() {
  const reads = Array.from({ length: PARALLEL_READS }, () => fs.promises.readFile(SELF));
  const sizes = await Promise.all(reads);
  const result = await squares([1, 2, 3, 4]);
  return `threads:ok reads=${sizes.length} squares=${result.join(",")}`;
}

function hold(megabytes) {
  while (held.length < megabytes) held.push(Buffer.alloc(BYTES_PER_MB, 1));
  return `hold:${held.length} limit=${dataLimit()}`;
}

console.log("ready");
for await (const line of readline.createInterface({ input: process.stdin })) {
  try {
    const [command, argument] = line.split(" ");
    if (command === "threads") console.log(await threads());
    else if (command === "hold") console.log(hold(Number(argument)));
    else console.log("unknown");
  } catch (error) {
    console.log(`failed:${error?.code ?? error?.name ?? "Error"}`);
  }
}
"#;

fn real_node() -> String {
    let Some(value) = std::env::var_os(E2E_NODE_ENV).filter(|value| !value.is_empty()) else {
        panic!("需要环境变量 {E2E_NODE_ENV}：Node 可执行文件的绝对路径");
    };
    assert!(
        Path::new(&value).is_file(),
        "{E2E_NODE_ENV} 指向的文件不存在"
    );
    value.into_string().expect("Node 的路径是 UTF-8")
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要已被 AppArmor 放行的启动器和一份 Node，见文件头"]
async fn node_worker_with_the_smallest_manifest_value_runs_threads_and_gets_what_it_states() {
    let node = real_node();
    let package = Package::new();
    let entry = package.write("main.mjs", WORKER, None);
    let mut worker = start_with_memory(&package, entry, Some(&node), SMALL_MANIFEST_MB).await;
    assert_eq!(worker.reply().await, "ready");

    worker.send("threads").await;
    assert_eq!(worker.reply().await, "threads:ok reads=8 squares=1,4,9,16");

    // 进程自己看到的上限是清单值加 Node 那一截；线程池已经起满之后，清单写的那么多它还占得到。
    let limit = u64::from(SMALL_MANIFEST_MB + NODE_RUNTIME_OVERHEAD_MB) * BYTES_PER_MB;
    worker.send(&format!("hold {SMALL_MANIFEST_MB}")).await;
    assert_eq!(
        worker.reply().await,
        format!("hold:{SMALL_MANIFEST_MB} limit={limit}")
    );
    assert!(!worker.child.has_exited().expect("has_exited"), "还在运行");

    worker.child.terminate().await;
    assert!(worker.child.has_exited().expect("has_exited"));
}
