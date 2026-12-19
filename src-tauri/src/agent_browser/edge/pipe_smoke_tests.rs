//! 真实浏览器集成用例（默认 `#[ignore]`，手动运行）：CDP 走管道，**整棵浏览器进程树不监听任何
//! TCP 端口**。Windows 上是 Edge；Linux 上是 Google Chrome，要先设环境变量才会真的启动它，见
//! `smoke_support.rs`。
//!
//! ```text
//! cd src-tauri
//! cargo test --lib pipe_smoke -- --ignored --nocapture
//! ```
//!
//! 进程树取自 CDP `SystemInfo.getProcessInfo`（browser / renderer / gpu / utility 全在里面）。
//!
//! Windows 上监听端口取自 `netstat -ano -p TCP`：外部地址为 `*:0` 的行就是监听套接字。不按状态列
//! 的 `LISTENING` 判断，是因为那一列在部分语言版本的 Windows 上会被本地化。
//!
//! Linux 上不靠外部命令，直接读 `/proc`：`/proc/net/tcp`、`tcp6` 里每个监听套接字有一个编号，
//! 进程打开的描述符在 `/proc/<进程号>/fd` 里是指向 `socket:[编号]` 的链接，两边对上就知道监听
//! 套接字是谁的。读不了描述符目录的进程查不了，用例会在标准错误里把它们连同进程类型列出来（按
//! Chromium 沙箱的做法推，渲染进程会是这样，没在真机上看过）；浏览器主进程必须查得到，查不到用例
//! 直接失败：调试端口要是开了，就开在它身上。

use super::flavor::CURRENT;
use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};
use super::smoke_support::browser_for_smoke;
use serde_json::{json, Value};
use std::collections::HashSet;

/// 监听套接字的外部地址端口（IPv4 `0.0.0.0:0`、IPv6 `[::]:0` 都以它结尾）。
const LISTEN_FOREIGN_SUFFIX: &str = ":0";
/// `netstat -ano` 一行 TCP 记录的列数：协议、本地地址、外部地址、状态、PID。
const NETSTAT_TCP_COLUMNS: usize = 5;

/// `/proc/net/tcp`（`tcp6` 相同）一行按空白切开后用到的三列：本地地址、状态、套接字编号。
/// 出处：内核 `net/ipv4/tcp_ipv4.c` 的 `get_tcp4_sock`，发送和接收队列、定时器各自印成一列。
const PROC_TCP_LOCAL_COLUMN: usize = 1;
const PROC_TCP_STATE_COLUMN: usize = 3;
const PROC_TCP_INODE_COLUMN: usize = 9;
/// 状态列里的「监听」：内核的 `TCP_LISTEN` 是 10，按两位十六进制印出来。
const PROC_TCP_LISTEN_STATE: &str = "0A";
/// `/proc/<进程号>/fd/<n>` 这个链接指向套接字时，目标写成 `socket:[编号]`。
const SOCKET_LINK_PREFIX: &str = "socket:[";
const SOCKET_LINK_SUFFIX: &str = "]";
/// IPv4 这张表必须读得到，读不到用例就什么都证明不了。
#[cfg(target_os = "linux")]
const PROC_TCP_V4: &str = "/proc/net/tcp";
/// 关掉 IPv6 的机器上没有这张表，没有就不看。
#[cfg(target_os = "linux")]
const PROC_TCP_V6: &str = "/proc/net/tcp6";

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

/// 解析 `/proc/net/tcp` 或 `tcp6` 的内容，返回 `(本地地址, 套接字编号)` 形式的全部监听套接字。
/// 本地地址原样保留内核印的十六进制（如 `0100007F:2406`，冒号后面是端口）。
fn proc_listening_sockets(table: &str) -> Vec<(String, u64)> {
    table
        .lines()
        .filter_map(|line| {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.get(PROC_TCP_STATE_COLUMN) != Some(&PROC_TCP_LISTEN_STATE) {
                return None;
            }
            let inode = cols.get(PROC_TCP_INODE_COLUMN)?.parse().ok()?;
            Some((cols[PROC_TCP_LOCAL_COLUMN].to_string(), inode))
        })
        .collect()
}

/// 描述符链接的目标是套接字时取出它的编号，不是套接字返回 `None`。
fn socket_inode(link_target: &str) -> Option<u64> {
    link_target
        .strip_prefix(SOCKET_LINK_PREFIX)?
        .strip_suffix(SOCKET_LINK_SUFFIX)?
        .parse()
        .ok()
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

#[cfg(not(target_os = "linux"))]
fn netstat_tcp() -> String {
    let out = std::process::Command::new("netstat")
        .args(["-ano", "-p", "TCP"])
        .output()
        .expect("run netstat");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// 这些进程占着的监听套接字，`(本地地址, pid)`。
#[cfg(not(target_os = "linux"))]
fn listeners_owned_by(tree: &HashSet<u32>) -> Vec<(String, u32)> {
    listening_sockets(&netstat_tcp())
        .into_iter()
        .filter(|(_, pid)| tree.contains(pid))
        .collect()
}

/// 这些进程占着的监听套接字，`(本地地址, pid)`。读不了描述符目录的进程不在结果里，真机用例
/// 另在标准错误里把它们列出来。
#[cfg(target_os = "linux")]
fn listeners_owned_by(tree: &HashSet<u32>) -> Vec<(String, u32)> {
    let v4 = std::fs::read_to_string(PROC_TCP_V4).expect("read /proc/net/tcp");
    let v6 = std::fs::read_to_string(PROC_TCP_V6).unwrap_or_default();
    let mut listening = proc_listening_sockets(&v4);
    listening.extend(proc_listening_sockets(&v6));
    let mut owned = Vec::new();
    for &pid in tree {
        let Some(inodes) = socket_inodes_of(pid) else {
            continue;
        };
        for (local, inode) in &listening {
            if inodes.contains(inode) {
                owned.push((local.clone(), pid));
            }
        }
    }
    owned
}

/// 一个进程打开的全部套接字的编号；读不了它的描述符目录时是 `None`。
#[cfg(target_os = "linux")]
fn socket_inodes_of(pid: u32) -> Option<HashSet<u64>> {
    let entries = std::fs::read_dir(format!("/proc/{pid}/fd")).ok()?;
    let mut inodes = HashSet::new();
    for entry in entries.flatten() {
        // 列目录和读链接之间描述符可能已经关了，读不到的跳过。
        if let Ok(target) = std::fs::read_link(entry.path()) {
            inodes.extend(socket_inode(&target.to_string_lossy()));
        }
    }
    Some(inodes)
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

/// 样本的列数和写法照内核的格式串排：表头、一个监听、一个已连接、一个 IPv6 监听。
#[test]
fn proc_parser_picks_listening_rows_only() {
    let sample = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:2406 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 31337 1 x
   1: 0100007F:C350 0100007F:2406 01 00000000:00000000 00:00000000 00000000  1000        0 31338 1 x
   0: 00000000000000000000000000000000:01BD 00000000000000000000000000000000:0000 0A \
      00000000:00000000 00:00000000 00000000     0        0 4242 1 x
";
    assert_eq!(
        proc_listening_sockets(sample),
        vec![
            ("0100007F:2406".to_string(), 31337),
            ("00000000000000000000000000000000:01BD".to_string(), 4242),
        ]
    );
}

#[test]
fn socket_inode_reads_socket_links_only() {
    assert_eq!(socket_inode("socket:[31337]"), Some(31337));
    assert_eq!(socket_inode("pipe:[31337]"), None);
    assert_eq!(socket_inode("/dev/null"), None);
    assert_eq!(socket_inode("socket:[]"), None);
}

/// 不启动浏览器：自己开一个监听口，上面的查法必须在本进程名下查到它。查不到的话，真机用例里
/// 「浏览器没有监听」那句断言在这台机器上就不可信。
#[test]
#[cfg(target_os = "linux")]
fn proc_lookup_finds_this_process_own_listener() {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind a loopback port");
    let port = listener.local_addr().expect("local addr").port();
    let wanted = format!(":{port:04X}");
    let found = listeners_owned_by(&HashSet::from([std::process::id()]));
    assert!(
        found
            .iter()
            .any(|(local, _)| local.ends_with(wanted.as_str())),
        "port {port} is not among this process's listening sockets: {found:?}"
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
#[ignore = "launches the real system browser; run manually with --ignored"]
async fn pipe_smoke_edge_answers_cdp_without_listening_on_tcp() {
    let Some(exe) = browser_for_smoke("pipe_smoke") else {
        return;
    };
    let root = std::env::temp_dir().join(format!("stabledge-pipe-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let modes: &[EdgeMode] = if CURRENT.offscreen_window {
        &[EdgeMode::Headless, EdgeMode::WindowedOffscreen]
    } else {
        &[EdgeMode::Headless]
    };
    for &mode in modes {
        let LaunchedEdge {
            mut process,
            cdp,
            version,
        } = EdgeProcess::launch(&exe, &root.join(format!("{mode:?}")), mode)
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

        #[cfg(target_os = "linux")]
        assert!(
            socket_inodes_of(process.pid).is_some(),
            "cannot read the browser's own descriptors, the check below would prove nothing"
        );
        #[cfg(target_os = "linux")]
        for &pid in tree.iter().filter(|&&pid| socket_inodes_of(pid).is_none()) {
            let kind = super::smoke_support::process_kind(&info, pid);
            eprintln!("pipe_smoke {mode:?}: cannot read /proc/{pid}/fd ({kind}), not checked");
        }
        let leaked = listeners_owned_by(&tree);
        eprintln!("pipe_smoke {mode:?}: pid={} tree={tree:?}", process.pid);
        assert!(
            leaked.is_empty(),
            "the browser ({mode:?}) must not listen on any TCP port: {leaked:?}"
        );
        process.kill().await;
    }
    let _ = std::fs::remove_dir_all(&root);
}
