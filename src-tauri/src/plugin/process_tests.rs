#![cfg(target_os = "windows")]

use super::process::spawn;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const HANDSHAKE_TOKEN: &str = "sandbox-test-token";

/// 在 AppContainer 沙箱中启动 Worker 并完成一次 health 握手回路。
///
/// 启动失败必须让用例红：旧实现把任意 `Process launch failed` 都当作
/// “机器策略不允许沙箱”放行，结果 Windows 上沙箱 Worker 整整失效一段时间
/// 都没人发现（2026-08-16 空能力集导致 CreateProcessW 失败的报告）。
async fn assert_health_roundtrip(
    entrypoint: &Path,
    runtime: Option<&Path>,
    plugin_id: &str,
    data_dir: &Path,
    assert_embedded_db: bool,
) {
    let mut child = match spawn(
        entrypoint,
        runtime,
        plugin_id,
        Some(data_dir),
        "sandbox-test",
        HANDSHAKE_TOKEN,
        256,
        25,
    ) {
        Ok(child) => child,
        Err(error) => panic!("sandbox launch failed: {error}"),
    };
    let mut stdin = child.stdin.take().expect("stdin pipe");
    let stdout = child.stdout.take().expect("stdout pipe");
    let stderr = child.stderr.take().expect("stderr pipe");
    let write = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        stdin.write_all(
            format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":\"health\",\"method\":\"plugin.health\",\
                 \"params\":{{\"type\":\"health\",\"data\":{{\"handshake_token\":\"{HANDSHAKE_TOKEN}\"}}}}}}\n"
            )
            .as_bytes(),
        ),
    )
    .await;
    let mut line = String::new();
    let read = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        BufReader::new(stdout).read_line(&mut line),
    )
    .await;
    child.terminate().await;
    write.expect("health write timeout").expect("health write");
    read.expect("health read timeout").expect("health read");
    // 不锁定 JSON 空白风格：Python `json.dumps` 默认在冒号后带空格。
    if !line.contains("health_result") {
        let mut diagnostics = String::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            tokio::io::AsyncReadExt::read_to_string(&mut BufReader::new(stderr), &mut diagnostics),
        )
        .await;
        panic!("unexpected health response line: {line:?}; worker stderr: {diagnostics}");
    }
    assert_eq!(
        std::fs::read_to_string(data_dir.join("worker-data.txt")).expect("worker data file"),
        "ok"
    );
    if assert_embedded_db {
        assert!(
            data_dir.join("worker.sqlite3").is_file(),
            "sandbox worker could not create an embedded database"
        );
    }
    assert!(
        !data_dir
            .parent()
            .expect("plugin data root")
            .parent()
            .expect("data root")
            .join("other-plugin")
            .join("data")
            .join("forbidden.txt")
            .exists(),
        "sandbox worker wrote into another plugin data directory"
    );
}

#[tokio::test]
async fn appcontainer_launches_or_fails_closed() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let fixture = tempfile::tempdir().expect("plugin fixture");
    let data_root = tempfile::tempdir().expect("plugin data fixture");
    let data_dir = data_root.path().join("example-provider-test").join("data");
    std::fs::create_dir_all(&data_dir).expect("create plugin data");
    std::fs::create_dir_all(data_root.path().join("other-plugin").join("data"))
        .expect("create other plugin data");
    let entrypoint = fixture.path().join("provider.py");
    std::fs::write(
        &entrypoint,
        r#"import json, os, pathlib, sqlite3, sys
data_dir = pathlib.Path(os.environ["STABLEDGE_PLUGIN_DATA_DIR"])
data_dir.joinpath("worker-data.txt").write_text("ok")
with sqlite3.connect(data_dir / "worker.sqlite3") as db:
    db.execute("create table if not exists health (status text not null)")
    db.execute("insert into health values ('ok')")
try:
    data_dir.parent.parent.joinpath("other-plugin", "data", "forbidden.txt").write_text("bad")
except OSError:
    pass
for line in sys.stdin:
    request = json.loads(line)
    result = {"type": "health_result", "data": {"status": "ok"}}
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)
"#,
    )
    .expect("write provider fixture");
    let python = root.join("resources/python/python.exe");
    assert_health_roundtrip(
        &entrypoint,
        Some(&python),
        "example.provider.test",
        &data_dir,
        true,
    )
    .await;
}

/// Node 入口回归：命令行 argv[0] 缺失时，Node 会把脚本路径吞作程序名并
/// 因未知选项秒退（2026-08-03 perf-monitor Worker 秒退风暴的根因），
/// Python 场景无法覆盖该形态。
#[tokio::test]
async fn appcontainer_launches_node_worker() {
    let Some(node) = node_runtime() else {
        eprintln!("skipping: no bundled or system node runtime available");
        return;
    };
    let fixture = tempfile::tempdir().expect("plugin fixture");
    let data_root = tempfile::tempdir().expect("plugin data fixture");
    let data_dir = data_root.path().join("example-provider-node").join("data");
    std::fs::create_dir_all(&data_dir).expect("create plugin data");
    std::fs::create_dir_all(data_root.path().join("other-plugin").join("data"))
        .expect("create other plugin data");
    let entrypoint = fixture.path().join("provider.mjs");
    std::fs::write(
        &entrypoint,
        r#"import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
const dataDir = process.env.STABLEDGE_PLUGIN_DATA_DIR;
fs.writeFileSync(path.join(dataDir, "worker-data.txt"), "ok");
try {
  fs.writeFileSync(path.join(dataDir, "..", "..", "other-plugin", "data", "forbidden.txt"), "bad");
} catch {}
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const request = JSON.parse(line);
  const result = { type: "health_result", data: { status: "ok" } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
});
"#,
    )
    .expect("write provider fixture");
    assert_health_roundtrip(
        &entrypoint,
        Some(&node),
        "example.provider.node-test",
        &data_dir,
        false,
    )
    .await;
}

/// 多文件 Node Worker 回归：ESM loader 对每个相对 `import` 都做 realpath，
/// `--preserve-symlinks-main` 只保住入口，第一条 `import` 就在 AppContainer 里
/// EPERM 秒退，宿主只看到 EOF（能力探测报告 P0-1 的根因）。
#[tokio::test]
async fn appcontainer_launches_multi_file_node_worker() {
    let Some(node) = node_runtime() else {
        eprintln!("skipping: no bundled or system node runtime available");
        return;
    };
    let fixture = tempfile::tempdir().expect("plugin fixture");
    let data_root = tempfile::tempdir().expect("plugin data fixture");
    let data_dir = data_root.path().join("example-provider-multi").join("data");
    std::fs::create_dir_all(&data_dir).expect("create plugin data");
    std::fs::create_dir_all(data_root.path().join("other-plugin").join("data"))
        .expect("create other plugin data");
    std::fs::create_dir_all(fixture.path().join("lib")).expect("create lib dir");
    std::fs::write(
        fixture.path().join("lib").join("respond.mjs"),
        r#"import fs from "node:fs";
import path from "node:path";
export function bootstrap() {
  const dataDir = process.env.STABLEDGE_PLUGIN_DATA_DIR;
  fs.writeFileSync(path.join(dataDir, "worker-data.txt"), "ok");
}
export function respond(request) {
  const result = { type: "health_result", data: { status: "ok" } };
  return JSON.stringify({ jsonrpc: "2.0", id: request.id, result });
}
"#,
    )
    .expect("write lib module");
    let entrypoint = fixture.path().join("main.mjs");
    std::fs::write(
        &entrypoint,
        r#"import readline from "node:readline";
import { bootstrap, respond } from "./lib/respond.mjs";
bootstrap();
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  process.stdout.write(`${respond(JSON.parse(line))}\n`);
});
"#,
    )
    .expect("write entry module");
    assert_health_roundtrip(
        &entrypoint,
        Some(&node),
        "example.provider.multi-file-test",
        &data_dir,
        false,
    )
    .await;
}

fn node_runtime() -> Option<PathBuf> {
    let bundled =
        crate::runtime_bin::node_exe(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"));
    if bundled.exists() {
        return Some(bundled);
    }
    std::env::split_paths(&std::env::var_os(crate::runtime_bin::ENV_PATH)?)
        .map(|dir| dir.join("node.exe"))
        .find(|candidate| candidate.exists())
}

/// 沙箱 Node 里 `child_process` 必须**同步失败**而不是挂死。
///
/// AppContainer 对 `CreateProcessW` 的真实行为是永不返回：Node 不先在 Permission Model
/// 层拦下来，`spawn`/`execSync` 会把整个事件循环冻住，Worker 从此不回任何帧（能力探测
/// `probe.report` 30s 超时、整组 Worker 项"未测"的根因）。这里同时验证异步与同步两条路径。
#[tokio::test]
async fn appcontainer_node_worker_denies_child_process_synchronously() {
    let Some(node) = node_runtime() else {
        eprintln!("skipping: no bundled or system node runtime available");
        return;
    };
    let fixture = tempfile::tempdir().expect("plugin fixture");
    let data_dir = fixture.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("create plugin data");
    let entrypoint = fixture.path().join("main.mjs");
    std::fs::write(
        &entrypoint,
        r#"import cp from "node:child_process";
const codes = [];
try { cp.spawn("cmd", ["/c", "echo", "probe"]); codes.push("spawn:returned"); }
catch (error) { codes.push(`spawn:${error.code}`); }
try { cp.execSync("cmd /c echo probe", { timeout: 4000 }); codes.push("execSync:returned"); }
catch (error) { codes.push(`execSync:${error.code}`); }
process.stdout.write(JSON.stringify(codes) + "\n");
"#,
    )
    .expect("write entry module");
    let mut child = spawn(
        &entrypoint,
        Some(&node),
        "example.provider.child-process-test",
        Some(&data_dir),
        "sandbox-test",
        HANDSHAKE_TOKEN,
        256,
        25,
    )
    .expect("sandbox launch");
    let stdout = child.stdout.take().expect("stdout pipe");
    let mut line = String::new();
    let read = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        BufReader::new(stdout).read_line(&mut line),
    )
    .await;
    child.terminate().await;
    read.expect("child_process probe must not hang")
        .expect("read stdout");
    assert_eq!(
        line.trim(),
        r#"["spawn:ERR_ACCESS_DENIED","execSync:ERR_ACCESS_DENIED"]"#
    );
}
