//! 真实 Edge 集成用例（默认 `#[ignore]`，手动运行）：CDP 走管道，**整棵 Edge 进程树不监听任何
//! TCP 端口**。
//!
//! ```text
//! cd src-tauri
//! cargo test --lib pipe_smoke -- --ignored --nocapture
//! ```
//!
//! 进程树取自 CDP `SystemInfo.getProcessInfo`（browser / renderer / gpu / utility 全在里面），
//! 监听端口取自 `netstat -ano -p TCP`：外部地址为 `*:0` 的行就是监听套接字。不按状态列
//! 的 `LISTENING` 判断，是因为那一列在部分语言版本的 Windows 上会被本地化。

use super::locate::locate_edge;
use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::process::Command;

/// 监听套接字的外部地址端口（IPv4 `0.0.0.0:0`、IPv6 `[::]:0` 都以它结尾）。
const LISTEN_FOREIGN_SUFFIX: &str = ":0";
/// `netstat -ano` 一行 TCP 记录的列数：协议、本地地址、外部地址、状态、PID。
const NETSTAT_TCP_COLUMNS: usize = 5;

/// 解析 `netstat -ano -p TCP` 输出，返回 `(本地地址, pid)` 形式的全部监听套接字。
fn listening_sockets(netstat: &str) -> Vec<(String, u32)> {
    netstat
        .lines()
        .filter_map(|line| {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() != NETSTAT_TCP_COLUMNS || !cols[0].eq_ignore_ascii_case("TCP") {
                return None;
            }
            if !cols[2].ends_with(LISTEN_FOREIGN_SUFFIX) {
                return None;
            }
            Some((cols[1].to_string(), cols[4].parse().ok()?))
        })
        .collect()
}

/// `SystemInfo.getProcessInfo` 结果里的全部进程 id。
fn process_tree_ids(info: &Value) -> HashSet<u32> {
    info["processInfo"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["id"].as_u64())
        .filter_map(|id| u32::try_from(id).ok())
        .collect()
}

fn netstat_tcp() -> String {
    let out = Command::new("netstat")
        .args(["-ano", "-p", "TCP"])
        .output()
        .expect("run netstat");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[test]
fn netstat_parser_picks_listening_rows_only() {
    let sample = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1104
  TCP    127.0.0.1:9222         0.0.0.0:0              LISTENING       4242
  TCP    127.0.0.1:50000        127.0.0.1:9222         ESTABLISHED     777
  TCP    [::]:445               [::]:0                 LISTENING       4
";
    assert_eq!(
        listening_sockets(sample),
        vec![
            ("0.0.0.0:135".to_string(), 1104),
            ("127.0.0.1:9222".to_string(), 4242),
            ("[::]:445".to_string(), 4),
        ]
    );
}

#[test]
fn process_tree_ids_reads_every_process_kind() {
    let info = json!({ "processInfo": [
        { "type": "browser", "id": 10 },
        { "type": "renderer", "id": 11 },
        { "type": "GPU", "id": 12 },
    ]});
    assert_eq!(process_tree_ids(&info), HashSet::from([10, 11, 12]));
    assert!(process_tree_ids(&json!({})).is_empty());
}

#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn pipe_smoke_edge_answers_cdp_without_listening_on_tcp() {
    let Some(install) = locate_edge() else {
        eprintln!("pipe_smoke: system Edge not found, skipping");
        return;
    };
    let root = std::env::temp_dir().join(format!("stabledge-pipe-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
        let LaunchedEdge {
            mut process,
            cdp,
            version,
        } = EdgeProcess::launch(&install.exe, &root.join(format!("{mode:?}")), mode)
            .await
            .expect("launch over pipe");
        assert!(version["product"].as_str().is_some(), "{version}");

        // 开一个真页面，让 renderer / network 进程都起来后再查端口。
        cdp.send("Target.createTarget", json!({ "url": "about:blank" }), None)
            .await
            .expect("createTarget");
        let info = cdp
            .send("SystemInfo.getProcessInfo", json!({}), None)
            .await
            .expect("getProcessInfo");
        let mut tree = process_tree_ids(&info);
        tree.insert(process.pid);

        let leaked: Vec<_> = listening_sockets(&netstat_tcp())
            .into_iter()
            .filter(|(_, pid)| tree.contains(pid))
            .collect();
        eprintln!("pipe_smoke {mode:?}: pid={} tree={tree:?}", process.pid);
        assert!(
            leaked.is_empty(),
            "Edge ({mode:?}) must not listen on any TCP port: {leaked:?}"
        );
        process.kill().await;
    }
    let _ = std::fs::remove_dir_all(&root);
}
